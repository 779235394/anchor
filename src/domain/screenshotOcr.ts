import type { TranslationLangCode, TranslationTargetPref } from './types';

export type { TranslationLangCode, TranslationTargetPref };

export type TranslationEngineKind = 'macos_native' | 'local_bergamot';

export interface TranslationLanguageMeta {
  code: TranslationLangCode;
  labelZh: string;
  labelEn: string;
  nativeLabel: string;
  approxDownloadMb: number;
  windowsOcrPrefix: string;
}

export const TRANSLATION_LANGUAGES: readonly TranslationLanguageMeta[] = [
  {
    code: 'zh-Hans',
    labelZh: '简体中文',
    labelEn: 'Chinese (Simplified)',
    nativeLabel: '简体中文',
    approxDownloadMb: 72,
    windowsOcrPrefix: 'zh-Hans',
  },
  {
    code: 'en',
    labelZh: '英语',
    labelEn: 'English',
    nativeLabel: 'English',
    approxDownloadMb: 0,
    windowsOcrPrefix: 'en',
  },
  {
    code: 'ja',
    labelZh: '日语',
    labelEn: 'Japanese',
    nativeLabel: '日本語',
    approxDownloadMb: 71,
    windowsOcrPrefix: 'ja',
  },
  {
    code: 'ko',
    labelZh: '韩语',
    labelEn: 'Korean',
    nativeLabel: '한국어',
    approxDownloadMb: 72,
    windowsOcrPrefix: 'ko',
  },
  {
    code: 'zh-Hant',
    labelZh: '繁体中文',
    labelEn: 'Chinese (Traditional)',
    nativeLabel: '繁體中文',
    approxDownloadMb: 72,
    windowsOcrPrefix: 'zh-Hant',
  },
  {
    code: 'de',
    labelZh: '德语',
    labelEn: 'German',
    nativeLabel: 'Deutsch',
    approxDownloadMb: 48,
    windowsOcrPrefix: 'de',
  },
  {
    code: 'fr',
    labelZh: '法语',
    labelEn: 'French',
    nativeLabel: 'Français',
    approxDownloadMb: 50,
    windowsOcrPrefix: 'fr',
  },
  {
    code: 'es',
    labelZh: '西班牙语',
    labelEn: 'Spanish',
    nativeLabel: 'Español',
    approxDownloadMb: 49,
    windowsOcrPrefix: 'es',
  },
  {
    code: 'ru',
    labelZh: '俄语',
    labelEn: 'Russian',
    nativeLabel: 'Русский',
    approxDownloadMb: 47,
    windowsOcrPrefix: 'ru',
  },
] as const;

export function getTranslationLanguageLabel(code: TranslationLangCode, isEn: boolean): string {
  const meta = TRANSLATION_LANGUAGES.find((l) => l.code === code);
  if (!meta) return code;
  return isEn ? meta.labelEn : meta.labelZh;
}

export interface OcrLine {
  text: string;
  /** Normalized left edge within selection [0, 1] */
  x: number;
  /** Normalized top edge within selection [0, 1] (top-left origin) */
  y: number;
  /** Normalized width within selection [0, 1] */
  width: number;
  /** Normalized height within selection [0, 1] */
  height: number;
  confidence?: number;
}

export interface OcrResult {
  lines: OcrLine[];
  fullText: string;
  detectedLang: TranslationLangCode;
  engine: 'macos_vision' | 'windows_ocr';
  missingWindowsOcrLang?: string;
}

export interface ParagraphBlock {
  id: string;
  text: string;
  /** Combined normalized bounding rect [0, 1] */
  x: number;
  y: number;
  width: number;
  height: number;
  lineCount: number;
  avgLineHeight: number;
}

export interface TranslationLangPackStatus {
  lang: TranslationLangCode;
  installed: boolean;
  isPivotHub?: boolean;
  downloadBytes?: number;
  diskBytes?: number;
  downloading?: boolean;
  progress?: number;
}

export interface TranslationEngineInfo {
  engine: TranslationEngineKind;
  cacheDir: string;
  windowsOcrLanguages: string[];
}

export interface NativeTranslateResult {
  ok: boolean;
  translations: string[];
  missingLangs: TranslationLangCode[];
  error?: string;
}

export interface TranslationDownloadProgress {
  lang: TranslationLangCode;
  phase:
    | 'fetching_manifest'
    | 'downloading'
    | 'decompressing'
    | 'verifying'
    | 'done'
    | 'cancelled'
    | 'error';
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  error?: string;
}

export interface LocalModelDirectionFiles {
  sourceLang: string;
  targetLang: string;
  modelName: string;
  modelRelPath: string;
  lexRelPath?: string;
  vocabRelPath?: string;
  srcVocabRelPath?: string;
  trgVocabRelPath?: string;
}

export interface LocalTranslationRoutePayload {
  wasmRelPath: string;
  steps: LocalModelDirectionFiles[];
}

export interface BlockBackdropStyle {
  fillStyle: string;
  textColor: string;
  borderColor: string | null;
  isFrosted: boolean;
}

export interface PixelBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FittedTranslationLayout {
  box: PixelBox;
  fontSize: number;
  lineHeight: number;
  lines: string[];
  truncated: boolean;
}

export interface RenderedTranslatedBlock {
  id: string;
  sourceText: string;
  translatedText: string;
  layout: FittedTranslationLayout;
  backdrop: BlockBackdropStyle;
}

const CJK_OR_KANA_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const CJK_PUNCT_RE = /[，。！？；：、（）【】《》「」『』“”‘’—…·]/;
const TRADITIONAL_HINT_RE =
  /[繁體臺臺灣國學點這說為時會來對個們過後開關機業還從讓問經頭動實應該題無車書長東進發見氣結話給裡麼聽愛樂變處點]/g;
const SIMPLIFIED_HINT_RE =
  /[简体国学点这说为时会来对个们过后开关机业还从让问经头动实应该题无车书长东进发见气结话给里么听爱乐变处]/g;
const GERMAN_HINT_RE = /[äöüßÄÖÜ]|\b(?:der|die|das|und|ist|nicht|mit|für|ein|eine|werden)\b/gi;
const FRENCH_HINT_RE = /[éèêëàâçîïôùûüœæ]|\b(?:les|des|est|pour|dans|avec|une|sur|pas|que)\b/gi;
const SPANISH_HINT_RE = /[ñáéíóúü¿¡]|\b(?:los|las|una|para|con|por|que|del|como|pero)\b/gi;
const LIST_BULLET_RE = /^(?:[-•·▪▸►*]|\d+[.)、]|[（(]\d+[)）]|[一二三四五六七八九十]+、)\s*/;

function clamp(v: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.max(min, Math.min(max, v));
}

/**
 * Cleans spurious spaces Windows WinRT OCR inserts between CJK glyphs & CJK punctuation,
 * while strictly preserving normal spaces inside English / Latin / numeric phrases.
 */
export function cleanWindowsCjkOcrSpaces(text: string): string {
  if (!text) return '';
  const chars = Array.from(text);
  const out: string[] = [];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (ch === ' ' || ch === '\t') {
      const prev = out.length > 0 ? out[out.length - 1] : '';
      let nextIdx = i + 1;
      while (nextIdx < chars.length && (chars[nextIdx] === ' ' || chars[nextIdx] === '\t')) {
        nextIdx++;
      }
      const next = nextIdx < chars.length ? chars[nextIdx] : '';
      const prevIsCjk = CJK_OR_KANA_RE.test(prev) || CJK_PUNCT_RE.test(prev);
      const nextIsCjk = CJK_OR_KANA_RE.test(next) || CJK_PUNCT_RE.test(next);
      if (prevIsCjk && nextIsCjk) {
        i = nextIdx - 1;
        continue;
      }
      if (prev && next && out[out.length - 1] !== ' ') {
        out.push(' ');
      }
      i = nextIdx - 1;
    } else {
      out.push(ch);
    }
  }
  return out.join('').trim();
}

/**
 * Lightweight Unicode-script & stopword heuristic to detect the primary language of OCR text.
 */
export function detectPrimaryLanguage(text: string): TranslationLangCode {
  const cleaned = text.trim();
  if (!cleaned) return 'en';

  let hiraganaKatakana = 0;
  let hangul = 0;
  let han = 0;
  let cyrillic = 0;
  let latin = 0;

  for (const ch of cleaned) {
    const cp = ch.codePointAt(0) ?? 0;
    if ((cp >= 0x3040 && cp <= 0x309f) || (cp >= 0x30a0 && cp <= 0x30ff) || (cp >= 0xff65 && cp <= 0xff9f)) {
      hiraganaKatakana++;
    } else if ((cp >= 0xac00 && cp <= 0xd7af) || (cp >= 0x1100 && cp <= 0x11ff) || (cp >= 0x3130 && cp <= 0x318f)) {
      hangul++;
    } else if ((cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3400 && cp <= 0x4dbf)) {
      han++;
    } else if (cp >= 0x0400 && cp <= 0x04ff) {
      cyrillic++;
    } else if ((cp >= 0x0041 && cp <= 0x005a) || (cp >= 0x0061 && cp <= 0x007a) || (cp >= 0x00c0 && cp <= 0x024f)) {
      latin++;
    }
  }

  // Japanese almost always mixes Kana with Kanji; even 2+ Kana characters strongly indicate Japanese.
  if (hiraganaKatakana >= 2 || (hiraganaKatakana >= 1 && hiraganaKatakana + han >= latin)) {
    return 'ja';
  }
  if (hangul >= 2 && hangul >= han && hangul >= latin * 0.4) {
    return 'ko';
  }
  if (cyrillic >= 3 && cyrillic >= latin) {
    return 'ru';
  }
  if (han >= 2 && han >= latin * 0.25) {
    const tradMatches = cleaned.match(TRADITIONAL_HINT_RE)?.length ?? 0;
    const simpMatches = cleaned.match(SIMPLIFIED_HINT_RE)?.length ?? 0;
    if (tradMatches >= 2 && tradMatches > simpMatches) {
      return 'zh-Hant';
    }
    return 'zh-Hans';
  }

  // Disambiguate Latin-script European languages when clear cues exist; default to English.
  const deScore = cleaned.match(GERMAN_HINT_RE)?.length ?? 0;
  const frScore = cleaned.match(FRENCH_HINT_RE)?.length ?? 0;
  const esScore = cleaned.match(SPANISH_HINT_RE)?.length ?? 0;
  const maxEuro = Math.max(deScore, frScore, esScore);
  if (maxEuro >= 2) {
    if (deScore === maxEuro && deScore > frScore && deScore > esScore) return 'de';
    if (frScore === maxEuro && frScore > deScore && frScore > esScore) return 'fr';
    if (esScore === maxEuro && esScore > deScore && esScore > frScore) return 'es';
  }

  return 'en';
}

/**
 * Resolves the target translation language given detected source language and user preference.
 * In `'auto'` mode: Chinese (Simplified/Traditional) -> English; all other languages -> Simplified Chinese.
 */
export function resolveSmartTargetLanguage(
  sourceLang: TranslationLangCode,
  preferredTarget: TranslationTargetPref = 'auto',
): TranslationLangCode {
  if (preferredTarget !== 'auto' && preferredTarget !== sourceLang) {
    return preferredTarget;
  }
  if (sourceLang === 'zh-Hans' || sourceLang === 'zh-Hant') {
    return 'en';
  }
  return 'zh-Hans';
}

/**
 * Computes which non-English local language packs are required for a given `(source, target)`
 * pair under the star-topology Pivot model (`en` is the zero-download hub).
 */
export function requiredLocalPacksForPair(
  sourceLang: TranslationLangCode,
  targetLang: TranslationLangCode,
  engine: TranslationEngineKind,
): TranslationLangCode[] {
  if (sourceLang === targetLang) return [];
  const needed: TranslationLangCode[] = [];
  if (engine === 'macos_native') {
    needed.push(sourceLang, targetLang);
    return needed;
  }
  if (sourceLang !== 'en') needed.push(sourceLang);
  if (targetLang !== 'en' && targetLang !== sourceLang) needed.push(targetLang);
  return needed;
}

function joinSegmentText(a: string, b: string): string {
  const left = a.trimEnd();
  const right = b.trimStart();
  if (!left) return right;
  if (!right) return left;

  // Rejoin hyphenated Latin line breaks like "transla-\ntion" -> "translation"
  if (/[A-Za-z]-$/.test(left) && /^[a-z]/.test(right)) {
    return left.slice(0, -1) + right;
  }
  const lastChar = Array.from(left).pop() ?? '';
  const firstChar = Array.from(right)[0] ?? '';
  const noSpaceBetween =
    (CJK_OR_KANA_RE.test(lastChar) || CJK_PUNCT_RE.test(lastChar)) &&
    (CJK_OR_KANA_RE.test(firstChar) || CJK_PUNCT_RE.test(firstChar));
  return noSpaceBetween ? `${left}${right}` : `${left} ${right}`;
}

function horizontalOverlapRatio(
  a: { x: number; width: number },
  b: { x: number; width: number },
): number {
  const left = Math.max(a.x, b.x);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const overlap = Math.max(0, right - left);
  const minW = Math.max(1e-6, Math.min(a.width, b.width));
  return overlap / minW;
}

/**
 * Groups raw OCR lines (normalized `[0, 1]` boxes) into natural reading-order `ParagraphBlock`s
 * so multi-line sentences translate coherently while preserving distinct buttons, headings, and columns.
 */
export function groupOcrLinesIntoParagraphs(lines: readonly OcrLine[]): ParagraphBlock[] {
  const valid = lines
    .filter((l) => l.text.trim().length > 0 && l.width > 0 && l.height > 0)
    .map((l) => ({
      text: l.text.trim(),
      x: clamp(l.x, 0, 1),
      y: clamp(l.y, 0, 1),
      width: clamp(l.width, 0.001, 1),
      height: clamp(l.height, 0.001, 1),
    }));

  if (valid.length === 0) return [];

  // Step 1: 采用满足严格全序的两阶段阅读顺序排序（先按中心纵坐标全序排序，再聚视觉行桶并按横坐标升序）
  const byY = [...valid].sort((a, b) => {
    const aMid = a.y + a.height / 2;
    const bMid = b.y + b.height / 2;
    if (aMid !== bMid) return aMid - bMid;
    if (a.x !== b.x) return a.x - b.x;
    return a.y - b.y;
  });

  const visualRows: Array<{ items: typeof valid; mid: number; avgH: number }> = [];
  for (const item of byY) {
    const mid = item.y + item.height / 2;
    const last = visualRows[visualRows.length - 1];
    if (last && Math.abs(mid - last.mid) <= Math.min(last.avgH, item.height) * 0.45) {
      const count = last.items.length;
      last.items.push(item);
      last.mid = (last.mid * count + mid) / (count + 1);
      last.avgH = (last.avgH * count + item.height) / (count + 1);
    } else {
      visualRows.push({ items: [item], mid, avgH: item.height });
    }
  }

  const sorted: typeof valid = [];
  for (const row of visualRows) {
    row.items.sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));
    sorted.push(...row.items);
  }

  const mergedRows: typeof valid = [];
  for (const item of sorted) {
    const prev = mergedRows[mergedRows.length - 1];
    if (prev) {
      const yOverlap =
        Math.min(prev.y + prev.height, item.y + item.height) - Math.max(prev.y, item.y);
      const minH = Math.min(prev.height, item.height);
      const gapX = item.x - (prev.x + prev.width);
      const hRatio = Math.max(prev.height, item.height) / Math.max(1e-6, minH);
      if (yOverlap / Math.max(1e-6, minH) >= 0.55 && hRatio <= 1.4 && gapX >= -minH * 0.5 && gapX <= minH * 1.35) {
        const right = Math.max(prev.x + prev.width, item.x + item.width);
        const top = Math.min(prev.y, item.y);
        const bottom = Math.max(prev.y + prev.height, item.y + item.height);
        prev.text = joinSegmentText(prev.text, item.text);
        prev.x = Math.min(prev.x, item.x);
        prev.y = top;
        prev.width = right - prev.x;
        prev.height = bottom - top;
        continue;
      }
    }
    mergedRows.push({ ...item });
  }

  // Step 2: Cluster rows vertically into logical paragraphs.
  interface AccumBlock {
    lines: typeof valid;
    x: number;
    y: number;
    right: number;
    bottom: number;
    sumHeight: number;
    lastLine: (typeof valid)[number];
  }

  const blocks: AccumBlock[] = [];
  for (const row of mergedRows) {
    let bestIdx = -1;
    let bestGap = Number.POSITIVE_INFINITY;

    for (let i = blocks.length - 1; i >= 0; i--) {
      const b = blocks[i];
      const avgH = b.sumHeight / b.lines.length;
      const gapY = row.y - b.lastLine.y - b.lastLine.height;

      // Must sit directly below the block's last line within natural line spacing
      if (gapY < -avgH * 0.25 || gapY > avgH * 0.9) continue;

      // Similar font size (prevents merging heading + body text)
      const hRatio = Math.max(row.height, avgH) / Math.max(1e-6, Math.min(row.height, avgH));
      if (hRatio > 1.42) continue;

      // Bullet/numbered list item starts a fresh paragraph block
      if (LIST_BULLET_RE.test(row.text)) continue;

      // Must belong to the same column: horizontal overlap & aligned left edge or center
      const overlap = horizontalOverlapRatio(
        { x: b.x, width: b.right - b.x },
        { x: row.x, width: row.width },
      );
      const leftDiff = Math.abs(row.x - b.x);
      const centerDiff = Math.abs(row.x + row.width / 2 - (b.x + b.right) / 2);
      const alignTol = Math.max(avgH * 2.4, 0.075);

      if (overlap < 0.22) continue;
      if (leftDiff > alignTol && centerDiff > alignTol) continue;

      if (gapY < bestGap) {
        bestGap = gapY;
        bestIdx = i;
      }
    }

    if (bestIdx >= 0) {
      const b = blocks[bestIdx];
      b.lines.push(row);
      b.x = Math.min(b.x, row.x);
      b.y = Math.min(b.y, row.y);
      b.right = Math.max(b.right, row.x + row.width);
      b.bottom = Math.max(b.bottom, row.y + row.height);
      b.sumHeight += row.height;
      b.lastLine = row;
    } else {
      blocks.push({
        lines: [row],
        x: row.x,
        y: row.y,
        right: row.x + row.width,
        bottom: row.y + row.height,
        sumHeight: row.height,
        lastLine: row,
      });
    }
  }

  return blocks
    .sort((a, b) => (Math.abs(a.y - b.y) < 0.015 ? a.x - b.x : a.y - b.y))
    .map((b, idx) => ({
      id: `p_${idx + 1}`,
      text: b.lines.reduce((acc, l) => joinSegmentText(acc, l.text), ''),
      x: b.x,
      y: b.y,
      width: Math.max(0.004, b.right - b.x),
      height: Math.max(0.004, b.bottom - b.y),
      lineCount: b.lines.length,
      avgLineHeight: b.sumHeight / b.lines.length,
    }));
}

function median(values: number[]): number {
  if (values.length === 0) return 255;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/**
 * Computes a clean opaque or frosted backdrop & high-contrast foreground color
 * from RGB pixels sampled just outside a paragraph block's edges.
 */
export function sampleBlockBackdropStyle(
  samples: readonly [number, number, number][],
): BlockBackdropStyle {
  if (samples.length === 0) {
    return {
      fillStyle: 'rgba(15, 23, 42, 0.88)',
      textColor: '#F8FAFC',
      borderColor: 'rgba(255, 255, 255, 0.14)',
      isFrosted: true,
    };
  }

  const rs = samples.map((s) => s[0]);
  const gs = samples.map((s) => s[1]);
  const bs = samples.map((s) => s[2]);
  const r = median(rs);
  const g = median(gs);
  const b = median(bs);

  let sumSq = 0;
  for (const [sr, sg, sb] of samples) {
    const dr = sr - r;
    const dg = sg - g;
    const db = sb - b;
    sumSq += (dr * dr + dg * dg + db * db) / 3;
  }
  const sigma = Math.sqrt(sumSq / samples.length);

  // WCAG perceived luminance (0..1)
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  const isLight = luminance > 0.52;

  if (sigma <= 28) {
    return {
      fillStyle: `rgba(${r}, ${g}, ${b}, 0.96)`,
      textColor: isLight ? '#111827' : '#F8FAFC',
      borderColor: null,
      isFrosted: false,
    };
  }

  return {
    fillStyle: isLight ? 'rgba(255, 255, 255, 0.90)' : 'rgba(15, 23, 42, 0.88)',
    textColor: isLight ? '#0F172A' : '#F8FAFC',
    borderColor: isLight ? 'rgba(15, 23, 42, 0.12)' : 'rgba(255, 255, 255, 0.16)',
    isFrosted: true,
  };
}

const NO_BREAK_START_RE = /^[，。！？；：、,.!?;:)\]】》」』”’%]/;

/**
 * Wraps mixed CJK / Latin text to fit within `maxWidth`, respecting word boundaries for Latin
 * and character boundaries for CJK while avoiding orphaned leading punctuation.
 */
export function wrapTextForWidth(
  text: string,
  maxWidth: number,
  measureWidth: (segment: string) => number,
): string[] {
  const safeMax = Math.max(16, maxWidth);
  const rawParagraphs = text.replace(/\r\n?/g, '\n').split('\n');
  const result: string[] = [];

  for (const para of rawParagraphs) {
    const trimmed = para.trim();
    if (!trimmed) continue;

    // Tokenize into CJK individual chars vs Latin/numeric word chunks + whitespace
    const tokens = trimmed.match(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]|[^\s\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]+|\s+/g) ?? [
      trimmed,
    ];

    let line = '';
    for (const token of tokens) {
      if (!line && /^\s+$/.test(token)) continue;
      const candidate = line + token;
      if (!line || measureWidth(candidate) <= safeMax) {
        line = candidate;
        continue;
      }

      // Avoid stranding closing punctuation at the beginning of the next line when barely over
      if (NO_BREAK_START_RE.test(token) && measureWidth(candidate) <= safeMax * 1.12) {
        line = candidate;
        continue;
      }

      if (line.trim()) {
        result.push(line.trimEnd());
      }

      if (/^\s+$/.test(token)) {
        line = '';
        continue;
      }

      // If a single Latin token itself exceeds maxWidth, hard-wrap it by characters
      if (measureWidth(token) > safeMax && token.length > 1) {
        let part = '';
        for (const ch of Array.from(token)) {
          if (part && measureWidth(part + ch) > safeMax) {
            result.push(part);
            part = ch;
          } else {
            part += ch;
          }
        }
        line = part;
      } else {
        line = token;
      }
    }

    if (line.trim()) {
      result.push(line.trimEnd());
    }
  }

  return result.length > 0 ? result : [text.trim()];
}

export interface TranslationFitOptions {
  /** Leftmost X inside selection this block may shift into (default 0) */
  minLeft?: number;
  /** Rightmost X inside selection this block may expand into (default selectionSize.width) */
  maxRight?: number;
}

/**
 * Computes an adaptive, readable in-place translation box and font size for a paragraph block.
 * Never truncates translated text with an ellipsis: when translation is longer than the source,
 * expands horizontally into free space (respecting neighboring columns) and vertically as needed
 * so 100% of the translated text remains completely visible and legible.
 */
export function computeFittedTranslationLayout(
  blockPx: PixelBox,
  translatedText: string,
  avgLineHeightPx: number,
  selectionSize: { width: number; height: number },
  measureWidth: (segment: string, fontSize: number) => number,
  options?: TranslationFitOptions,
): FittedTranslationLayout {
  const text = translatedText.trim();
  const padX = 5;
  const padY = 3;

  const minLeft = clamp(options?.minLeft ?? 0, 0, Math.max(0, selectionSize.width - 24));
  const maxRight = clamp(
    options?.maxRight ?? selectionSize.width,
    minLeft + 24,
    selectionSize.width,
  );

  const baseX = clamp(blockPx.x - padX, minLeft, Math.max(minLeft, maxRight - 24));
  const baseY = clamp(blockPx.y - padY, 0, Math.max(0, selectionSize.height - 16));
  const baseW = clamp(blockPx.width + padX * 2, 24, Math.max(24, maxRight - baseX));
  const baseH = Math.max(18, Math.ceil(blockPx.height + padY * 2));

  const maxFont = clamp(Math.round(avgLineHeightPx * 0.92), 11, 38);
  const comfortMinFont = Math.min(maxFont, Math.max(11, Math.round(maxFont * 0.78 * 10) / 10));
  const compactMinFont = Math.min(maxFont, 10.5);

  const tryFit = (fontSize: number, boxW: number, boxH: number) => {
    const innerW = Math.max(16, boxW - padX * 2);
    const lineHeight = Math.max(Math.round(fontSize * 1.24), Math.ceil(fontSize + 2));
    const lines = wrapTextForWidth(text, innerW, (s) => measureWidth(s, fontSize));
    const neededH = lines.length * lineHeight + padY * 2;
    return { fits: neededH <= boxH + 1, lines, lineHeight, neededH };
  };

  const searchFontForBox = (loInit: number, hiInit: number, boxW: number, boxH: number) => {
    if (!tryFit(loInit, boxW, boxH).fits) return null;
    let lo = loInit;
    let hi = hiInit;
    let best = tryFit(loInit, boxW, boxH);
    let bestFont = loInit;
    for (let iter = 0; iter < 10; iter++) {
      const mid = (lo + hi) / 2;
      const probe = tryFit(mid, boxW, boxH);
      if (probe.fits) {
        best = probe;
        bestFont = mid;
        lo = mid;
      } else {
        hi = mid;
      }
    }
    return {
      fontSize: Math.round(bestFont * 10) / 10,
      lineHeight: best.lineHeight,
      lines: best.lines,
      neededH: best.neededH,
    };
  };

  // Pass 1: Fits comfortably inside the original source box without growing at all
  const pass1 = searchFontForBox(comfortMinFont, maxFont, baseW, baseH);
  if (pass1) {
    return {
      box: { x: baseX, y: baseY, width: baseW, height: baseH },
      fontSize: pass1.fontSize,
      lineHeight: pass1.lineHeight,
      lines: pass1.lines,
      truncated: false,
    };
  }

  // Pass 2: Expand width cleanly into available space (or shift left if near right edge)
  // so short labels/buttons like "提交申请" -> "Submit Application" stay crisp on one row.
  const availRightW = Math.max(baseW, maxRight - baseX);
  const availSpanW = Math.max(availRightW, maxRight - minLeft);
  const singleLineW = Math.ceil(measureWidth(text, comfortMinFont)) + padX * 2 + 2;

  if (singleLineW <= availSpanW) {
    const desiredW = Math.max(baseW, singleLineW);
    const desiredX =
      baseX + desiredW <= maxRight ? baseX : Math.max(minLeft, maxRight - desiredW);
    const pass2 = searchFontForBox(comfortMinFont, maxFont, desiredW, baseH);
    if (pass2) {
      return {
        box: { x: desiredX, y: baseY, width: desiredW, height: baseH },
        fontSize: pass2.fontSize,
        lineHeight: pass2.lineHeight,
        lines: pass2.lines,
        truncated: false,
      };
    }
  }

  // Pass 3: Grow width thoughtfully within neighboring column bounds, then try fitting baseH at compactMinFont
  const narrowTargetW =
    baseW < 220 ? Math.min(availSpanW, Math.max(baseW * 2.4, Math.min(singleLineW, 280))) : baseW;
  const expandedW = clamp(
    Math.max(baseW, Math.min(availSpanW, Math.max(narrowTargetW, baseW * 1.2))),
    baseW,
    availSpanW,
  );
  const expandedX =
    baseX + expandedW <= maxRight ? baseX : Math.max(minLeft, maxRight - expandedW);

  const pass3SameHeight = searchFontForBox(compactMinFont, maxFont, expandedW, baseH);
  if (pass3SameHeight) {
    return {
      box: { x: expandedX, y: baseY, width: expandedW, height: baseH },
      fontSize: pass3SameHeight.fontSize,
      lineHeight: pass3SameHeight.lineHeight,
      lines: pass3SameHeight.lines,
      truncated: false,
    };
  }

  // Pass 4: Expand height dynamically to fit 100% of wrapped lines at a readable font size (ZERO truncation!)
  let chosenFont = comfortMinFont;
  let probe = tryFit(chosenFont, expandedW, Number.POSITIVE_INFINITY);
  if (probe.neededH > baseH * 1.75 && compactMinFont < chosenFont) {
    chosenFont = compactMinFont;
    probe = tryFit(chosenFont, expandedW, Number.POSITIVE_INFINITY);
  }

  // Tighten horizontal box width to actual longest wrapped line (never narrower than baseW so original text stays covered)
  const actualMaxLineW = probe.lines.reduce(
    (acc, ln) => Math.max(acc, Math.ceil(measureWidth(ln, chosenFont))),
    0,
  );
  const finalW = clamp(
    Math.max(baseW, actualMaxLineW + padX * 2 + 2),
    baseW,
    expandedW,
  );
  const finalX = baseX + finalW <= maxRight ? baseX : Math.max(minLeft, maxRight - finalW);
  const finalH = Math.max(baseH, Math.ceil(probe.neededH));

  // If the expanded box fits inside selection height by nudging Y upward slightly, keep it inside selection
  const finalY =
    baseY + finalH > selectionSize.height && finalH <= selectionSize.height
      ? Math.max(0, selectionSize.height - finalH)
      : baseY;

  return {
    box: {
      x: finalX,
      y: finalY,
      width: finalW,
      height: finalH,
    },
    fontSize: chosenFont,
    lineHeight: probe.lineHeight,
    lines: probe.lines,
    truncated: false,
  };
}

/**
 * Computes full-visibility, collision-free layouts for all translated paragraph blocks:
 * 1. Respects horizontal neighbor columns (prevents left-column expansion from covering right-column text);
 * 2. Expands width & height naturally when translation exceeds source length (zero ellipsis truncation);
 * 3. Pushes down vertically overlapping lower blocks in the same column cleanly.
 */
export function layoutTranslatedParagraphBlocks(
  blocks: readonly ParagraphBlock[],
  translations: readonly string[],
  backdrops: readonly BlockBackdropStyle[],
  selectionSize: { width: number; height: number },
  measureWidth: (segment: string, fontSize: number) => number,
): RenderedTranslatedBlock[] {
  const pixelBoxes: PixelBox[] = blocks.map((b) => ({
    x: b.x * selectionSize.width,
    y: b.y * selectionSize.height,
    width: b.width * selectionSize.width,
    height: b.height * selectionSize.height,
  }));

  const rendered: RenderedTranslatedBlock[] = blocks.map((block, idx) => {
    const cur = pixelBoxes[idx];
    let minLeft = 0;
    let maxRight = selectionSize.width;

    // Detect same-band horizontal neighbors so multi-column text never expands sideways into another column
    for (let j = 0; j < pixelBoxes.length; j++) {
      if (j === idx) continue;
      const other = pixelBoxes[j];
      const yOverlap =
        Math.min(cur.y + cur.height, other.y + other.height) - Math.max(cur.y, other.y);
      const minH = Math.max(1, Math.min(cur.height, other.height));
      if (yOverlap / minH < 0.3) continue;

      if (other.x >= cur.x + cur.width - 2) {
        const midpoint = (cur.x + cur.width + other.x) / 2;
        maxRight = Math.min(maxRight, Math.max(cur.x + cur.width + 2, midpoint - 2));
      } else if (other.x + other.width <= cur.x + 2) {
        const midpoint = (other.x + other.width + cur.x) / 2;
        minLeft = Math.max(minLeft, Math.min(cur.x - 2, midpoint + 2));
      }
    }

    const translatedText = (translations[idx] ?? block.text).trim() || block.text;
    const layout = computeFittedTranslationLayout(
      cur,
      translatedText,
      Math.max(12, block.avgLineHeight * selectionSize.height),
      selectionSize,
      measureWidth,
      { minLeft, maxRight },
    );

    return {
      id: block.id,
      sourceText: block.text,
      translatedText,
      layout,
      backdrop: backdrops[idx] ?? sampleBlockBackdropStyle([]),
    };
  });

  // Top-to-bottom vertical collision resolution: if an expanded block reaches into a lower block
  // sharing horizontal overlap, smoothly push the lower block down so every line stays readable.
  const order = rendered
    .map((_, idx) => idx)
    .sort((a, b) => rendered[a].layout.box.y - rendered[b].layout.box.y);

  const placed: PixelBox[] = [];
  for (const idx of order) {
    const box = rendered[idx].layout.box;
    let nextY = box.y;
    for (const prev of placed) {
      const hOverlap =
        Math.min(box.x + box.width, prev.x + prev.width) - Math.max(box.x, prev.x);
      const minW = Math.max(1, Math.min(box.width, prev.width));
      if (hOverlap / minW < 0.12) continue;

      const prevBottom = prev.y + prev.height + 3;
      if (nextY < prevBottom && nextY + box.height > prev.y) {
        nextY = prevBottom;
      }
    }
    box.y = nextY;
    placed.push(box);
  }

  return rendered;
}

/**
 * Computes the union rect (in viewport coordinates) covering the selection plus any expanded
 * translated blocks so live preview and exported/pinned PNGs never clip extended lines.
 */
export function computeTranslatedOverlayBounds(
  selection: PixelBox,
  blocks: readonly RenderedTranslatedBlock[],
  viewport: { width: number; height: number },
): PixelBox {
  let left = selection.x;
  let top = selection.y;
  let right = selection.x + selection.width;
  let bottom = selection.y + selection.height;

  for (const b of blocks) {
    left = Math.min(left, selection.x + b.layout.box.x);
    top = Math.min(top, selection.y + b.layout.box.y);
    right = Math.max(right, selection.x + b.layout.box.x + b.layout.box.width);
    bottom = Math.max(bottom, selection.y + b.layout.box.y + b.layout.box.height);
  }

  const clampedLeft = clamp(left, 0, Math.max(0, viewport.width - 1));
  const clampedTop = clamp(top, 0, Math.max(0, viewport.height - 1));
  const clampedRight = clamp(right, clampedLeft + 1, viewport.width);
  const clampedBottom = clamp(bottom, clampedTop + 1, viewport.height);

  return {
    x: clampedLeft,
    y: clampedTop,
    width: clampedRight - clampedLeft,
    height: clampedBottom - clampedTop,
  };
}
