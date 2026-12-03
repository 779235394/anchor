import { describe, expect, it } from 'vitest';
import {
  cleanWindowsCjkOcrSpaces,
  computeFittedTranslationLayout,
  computeTranslatedOverlayBounds,
  detectPrimaryLanguage,
  groupOcrLinesIntoParagraphs,
  layoutTranslatedParagraphBlocks,
  requiredLocalPacksForPair,
  resolveSmartTargetLanguage,
  sampleBlockBackdropStyle,
  wrapTextForWidth,
  type OcrLine,
  type ParagraphBlock,
} from '../screenshotOcr';

describe('cleanWindowsCjkOcrSpaces', () => {
  it('removes spurious spaces between CJK glyphs and punctuation while preserving English spaces', () => {
    expect(cleanWindowsCjkOcrSpaces('你 好 ， 世 界 ！')).toBe('你好，世界！');
    expect(cleanWindowsCjkOcrSpaces('Hello World 中 文 测 试 123')).toBe('Hello World 中文测试 123');
    expect(cleanWindowsCjkOcrSpaces('日 本 語 テ ス ト')).toBe('日本語テスト');
    expect(cleanWindowsCjkOcrSpaces('  React  19   is   fast  ')).toBe('React 19 is fast');
  });
});

describe('detectPrimaryLanguage & resolveSmartTargetLanguage', () => {
  it('detects Japanese, Korean, Simplified/Traditional Chinese, Russian, and English accurately', () => {
    expect(detectPrimaryLanguage('こんにちは世界、これは日本語のテストです。')).toBe('ja');
    expect(detectPrimaryLanguage('안녕하세요 세계 테스트입니다')).toBe('ko');
    expect(detectPrimaryLanguage('这是一个简体中文截图翻译测试。')).toBe('zh-Hans');
    expect(detectPrimaryLanguage('這是一個繁體中文測試畫面，臺灣用戶常見。')).toBe('zh-Hant');
    expect(detectPrimaryLanguage('Привет мир, это тест перевода')).toBe('ru');
    expect(detectPrimaryLanguage('Build succeeded with 0 warnings.')).toBe('en');
    expect(detectPrimaryLanguage('Das ist nicht für eine große Anwendung geeignet.')).toBe('de');
  });

  it('resolves auto target language smartly and respects explicit user override', () => {
    expect(resolveSmartTargetLanguage('zh-Hans', 'auto')).toBe('en');
    expect(resolveSmartTargetLanguage('zh-Hant', 'auto')).toBe('en');
    expect(resolveSmartTargetLanguage('en', 'auto')).toBe('zh-Hans');
    expect(resolveSmartTargetLanguage('ja', 'auto')).toBe('zh-Hans');
    expect(resolveSmartTargetLanguage('ja', 'en')).toBe('en');
    // When explicit override matches source language, falls back gracefully instead of self-translating
    expect(resolveSmartTargetLanguage('zh-Hans', 'zh-Hans')).toBe('en');
  });

  it('computes required local language packs accurately for star pivot vs macOS native', () => {
    expect(requiredLocalPacksForPair('ja', 'zh-Hans', 'local_bergamot')).toEqual(['ja', 'zh-Hans']);
    expect(requiredLocalPacksForPair('en', 'ja', 'local_bergamot')).toEqual(['ja']);
    expect(requiredLocalPacksForPair('zh-Hans', 'en', 'local_bergamot')).toEqual(['zh-Hans']);
    expect(requiredLocalPacksForPair('en', 'ja', 'macos_native')).toEqual(['en', 'ja']);
    expect(requiredLocalPacksForPair('en', 'en', 'local_bergamot')).toEqual([]);
  });
});

describe('groupOcrLinesIntoParagraphs', () => {
  it('merges multi-line English paragraph and de-hyphenates line breaks while keeping headings separate', () => {
    const lines: OcrLine[] = [
      { text: 'Architecture Overview', x: 0.05, y: 0.05, width: 0.45, height: 0.09 },
      { text: 'Anchor provides local-first transla-', x: 0.05, y: 0.22, width: 0.72, height: 0.045 },
      { text: 'tion without cloud lock-in.', x: 0.05, y: 0.28, width: 0.55, height: 0.045 },
    ];
    const blocks = groupOcrLinesIntoParagraphs(lines);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].text).toBe('Architecture Overview');
    expect(blocks[1].text).toBe('Anchor provides local-first translation without cloud lock-in.');
    expect(blocks[1].lineCount).toBe(2);
  });

  it('keeps side-by-side two-column layout separate and joins CJK lines without inserting spaces', () => {
    const lines: OcrLine[] = [
      { text: '左栏第一行内容', x: 0.04, y: 0.1, width: 0.36, height: 0.05 },
      { text: '左栏第二行接续', x: 0.04, y: 0.17, width: 0.36, height: 0.05 },
      { text: 'Right col line 1', x: 0.56, y: 0.1, width: 0.38, height: 0.05 },
      { text: 'Right col line 2', x: 0.56, y: 0.17, width: 0.38, height: 0.05 },
    ];
    const blocks = groupOcrLinesIntoParagraphs(lines);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].text).toBe('左栏第一行内容左栏第二行接续');
    expect(blocks[1].text).toBe('Right col line 1 Right col line 2');
  });

  it('starts a new paragraph block on bullet list markers', () => {
    const lines: OcrLine[] = [
      { text: '1. First item text', x: 0.08, y: 0.1, width: 0.5, height: 0.05 },
      { text: '2. Second item text', x: 0.08, y: 0.165, width: 0.52, height: 0.05 },
    ];
    const blocks = groupOcrLinesIntoParagraphs(lines);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].text).toBe('1. First item text');
    expect(blocks[1].text).toBe('2. Second item text');
  });
});

describe('sampleBlockBackdropStyle', () => {
  it('picks solid fill with dark text on uniform light UI background', () => {
    const style = sampleBlockBackdropStyle([
      [248, 250, 252],
      [246, 249, 251],
      [250, 250, 252],
      [247, 248, 250],
    ]);
    expect(style.isFrosted).toBe(false);
    expect(style.textColor).toBe('#111827');
    expect(style.fillStyle).toContain('rgba(');
  });

  it('picks solid dark fill with light text on uniform dark IDE background', () => {
    const style = sampleBlockBackdropStyle([
      [24, 28, 36],
      [25, 29, 37],
      [23, 27, 35],
    ]);
    expect(style.isFrosted).toBe(false);
    expect(style.textColor).toBe('#F8FAFC');
  });

  it('falls back to frosted high-contrast card on noisy photo backdrop', () => {
    const style = sampleBlockBackdropStyle([
      [20, 30, 40],
      [240, 210, 180],
      [15, 220, 50],
      [220, 30, 200],
    ]);
    expect(style.isFrosted).toBe(true);
    expect(style.borderColor).not.toBeNull();
  });
});

describe('wrapTextForWidth & computeFittedTranslationLayout', () => {
  const approxMeasure = (s: string, fs = 14) => {
    let w = 0;
    for (const ch of s) {
      w += (ch.codePointAt(0) ?? 0) > 0xff ? fs : fs * 0.58;
    }
    return w;
  };

  it('wraps mixed CJK and English text cleanly within width budget', () => {
    const lines = wrapTextForWidth(
      'Anchor 是一款本地优先的个人桌面工作台软件。',
      110,
      (s) => approxMeasure(s, 14),
    );
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join('')).toContain('Anchor');
  });

  it('never truncates longer translations with ellipsis and expands cleanly to show every word', () => {
    const longEn =
      'Local-first offline translation directly over your screenshot selection without ever chopping off text.';
    const layout = computeFittedTranslationLayout(
      { x: 20, y: 20, width: 120, height: 24 },
      longEn,
      18,
      { width: 260, height: 140 },
      approxMeasure,
    );
    expect(layout.truncated).toBe(false);
    expect(layout.lines.join(' ')).not.toContain('…');
    expect(layout.lines.join(' ')).toContain('chopping off text.');
    expect(layout.fontSize).toBeGreaterThanOrEqual(10.5);
  });

  it('expands short Chinese button labels horizontally into free space on a single crisp line', () => {
    const layout = computeFittedTranslationLayout(
      { x: 20, y: 20, width: 52, height: 22 },
      'Submit Application',
      16,
      { width: 320, height: 120 },
      approxMeasure,
    );
    expect(layout.truncated).toBe(false);
    expect(layout.lines).toEqual(['Submit Application']);
    expect(layout.box.width).toBeGreaterThan(100);
  });

  it('pushes down lower paragraphs when an upper translation expands vertically and protects side columns', () => {
    const blocks: ParagraphBlock[] = [
      { id: 'p_1', text: '第一段中文', x: 0.05, y: 0.1, width: 0.4, height: 0.12, lineCount: 1, avgLineHeight: 0.12 },
      { id: 'p_2', text: '第二段中文', x: 0.05, y: 0.25, width: 0.4, height: 0.12, lineCount: 1, avgLineHeight: 0.12 },
      { id: 'p_3', text: '右侧栏', x: 0.58, y: 0.1, width: 0.35, height: 0.12, lineCount: 1, avgLineHeight: 0.12 },
    ];
    const backdrops = blocks.map(() => sampleBlockBackdropStyle([[255, 255, 255]]));
    const rendered = layoutTranslatedParagraphBlocks(
      blocks,
      [
        'This first translated English paragraph is considerably longer and wraps onto multiple lines cleanly.',
        'Second translated paragraph below it.',
        'Right side column',
      ],
      backdrops,
      { width: 300, height: 160 },
      approxMeasure,
    );
    const [topLeft, bottomLeft, topRight] = rendered;
    // Left column must NOT expand sideways into the right column
    expect(topLeft.layout.box.x + topLeft.layout.box.width).toBeLessThanOrEqual(topRight.layout.box.x + 2);
    // Lower left paragraph must be pushed cleanly below the expanded upper left paragraph
    expect(bottomLeft.layout.box.y).toBeGreaterThanOrEqual(
      topLeft.layout.box.y + topLeft.layout.box.height + 2,
    );
    // Every single block has zero truncation
    for (const r of rendered) {
      expect(r.layout.truncated).toBe(false);
      expect(r.layout.lines.join(' ')).not.toContain('…');
    }

    // Union bounds expand smoothly if any translated block grows past a tight selection height
    const union = computeTranslatedOverlayBounds(
      { x: 100, y: 100, width: 300, height: 60 },
      rendered,
      { width: 1440, height: 900 },
    );
    expect(union.height).toBeGreaterThanOrEqual(
      bottomLeft.layout.box.y + bottomLeft.layout.box.height,
    );
  });
});
