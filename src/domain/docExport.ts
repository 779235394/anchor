import {
  DEFAULT_POETIC_SKIN,
  isAccentColor,
  normalizePoeticSkinId,
  type AccentColor,
  type PoeticSkinId,
} from './types';
import { getPoeticThemePreset } from './poeticThemes';
import { markdownToHtml } from './markdown';

/** 高清长图与预览画幅模式：桌面宽版（820px · 2×）或手机竖版（480px · 3×） */
export type ExportPngLayout = 'desktop' | 'mobile';

const EXPORT_SANS_FONT =
  '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "SF Pro Text", "Microsoft YaHei UI", "Segoe UI Variable", sans-serif';
const EXPORT_SERIF_FONT =
  '"Songti SC", "STSong", "Noto Serif SC", "Source Han Serif SC", "SimSun", Georgia, "Times New Roman", serif';
const EXPORT_MONO_FONT = '"SF Mono", Menlo, Monaco, Consolas, "Courier New", monospace';

/** 导出排版使用的 5 档系统强调色精确映射（与 tokens.css 保持一致） */
const EXPORT_ACCENT_MAP: Record<
  AccentColor,
  {
    light: string;
    dark: string;
    inkLight: string;
    inkDark: string;
    softLight: string;
    softDark: string;
  }
> = {
  brass: {
    light: '#8C6829',
    dark: '#D2AA6B',
    inkLight: '#FFFFFF',
    inkDark: '#1B1406',
    softLight: 'rgba(140, 104, 41, 0.13)',
    softDark: 'rgba(210, 170, 107, 0.20)',
  },
  blue: {
    light: '#007AFF',
    dark: '#4A9BFF',
    inkLight: '#FFFFFF',
    inkDark: '#FFFFFF',
    softLight: 'rgba(0, 122, 255, 0.12)',
    softDark: 'rgba(74, 155, 255, 0.22)',
  },
  chart: {
    light: '#2B7FA8',
    dark: '#70B9DC',
    inkLight: '#FFFFFF',
    inkDark: '#06202B',
    softLight: 'rgba(43, 127, 168, 0.13)',
    softDark: 'rgba(112, 185, 220, 0.20)',
  },
  green: {
    light: '#1F9D63',
    dark: '#4ECA90',
    inkLight: '#FFFFFF',
    inkDark: '#062417',
    softLight: 'rgba(31, 157, 99, 0.13)',
    softDark: 'rgba(78, 202, 144, 0.20)',
  },
  graphite: {
    light: '#3A3A3C',
    dark: '#C0C8D0',
    inkLight: '#FFFFFF',
    inkDark: '#11161C',
    softLight: 'rgba(58, 58, 60, 0.12)',
    softDark: 'rgba(192, 200, 208, 0.20)',
  },
};

/** 读取当前文档生效的系统强调色，缺省为 brass 黄铜 */
function resolveActiveExportAccent(explicit?: AccentColor): AccentColor {
  if (explicit && isAccentColor(explicit)) return explicit;
  if (typeof document !== 'undefined') {
    const raw = document.documentElement.dataset.accent;
    if (isAccentColor(raw)) return raw;
  }
  return 'brass';
}

function escapeHtml(text: string): string {
  return (text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 将交互式任务列表复选框替换为静态打印符号，确保所有原生 PDF/HTML 导出引擎渲染一致。
 */
function renderStaticCheckboxes(html: string): string {
  return html
    .replace(
      /<input\b[^>]*type="checkbox"[^>]*checked="checked"[^>]*>/gi,
      '<span class="pdf-cb pdf-cb-checked" aria-hidden="true">✓</span>',
    )
    .replace(
      /<input\b[^>]*type="checkbox"[^>]*>/gi,
      '<span class="pdf-cb" aria-hidden="true"></span>',
    );
}

/** 为导出的静态 HTML 表格直接应用列对齐内联样式，确保离线打开与打印精准对齐 */
function applyStaticTableAlignments(html: string): string {
  return html.replace(
    /<div class="tableWrapper" data-col-align="([^"]*)">([\s\S]*?)<\/div>/g,
    (full, alignCsv: string, inner: string) => {
      const aligns = alignCsv.split(',').map((a) => a.trim());
      if (aligns.every((a) => !a)) return full;
      const styledInner = inner.replace(/<tr>([\s\S]*?)<\/tr>/g, (_rowM, rowContent: string) => {
        let colIdx = 0;
        const nextRow = rowContent.replace(/<(th|td)>/g, (_cellM, tag: string) => {
          const a = aligns[colIdx];
          colIdx += 1;
          if (a === 'left' || a === 'center' || a === 'right') {
            return `<${tag} style="text-align:${a}">`;
          }
          return `<${tag}>`;
        });
        return `<tr>${nextRow}</tr>`;
      });
      return `<div class="tableWrapper" data-col-align="${alignCsv}">${styledInner}</div>`;
    },
  );
}

/** 解码基础 HTML 实体供异步公式与图表预渲染还原源码 */
function decodeBasicHtmlEntities(raw: string): string {
  return raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/** 解析最终生效的诗境标识与底层明暗极性（十套固定诗境始终保持固有极性，仅海月潮生响应浅/深参数） */
export function resolveExportSkinAndPolarity(
  uiSkin?: PoeticSkinId,
  explicitTheme?: 'light' | 'dark',
): { skin: PoeticSkinId; polarity: 'light' | 'dark' } {
  const skin = normalizePoeticSkinId(uiSkin ?? DEFAULT_POETIC_SKIN);
  const preset = getPoeticThemePreset(skin);
  if (preset.polarity === 'dark') {
    return { skin, polarity: 'dark' };
  }
  if (preset.polarity === 'light') {
    return { skin, polarity: 'light' };
  }
  return { skin, polarity: explicitTheme === 'dark' ? 'dark' : 'light' };
}

/** 内部统一视觉令牌（将原生海月潮生动态浅/深与十套固定古典诗境收口为单一渲染结构） */
interface ExportVisualTokens {
  skin: PoeticSkinId;
  polarity: 'light' | 'dark';
  isDark: boolean;
  canvasBg: string;
  paperBg: string;
  text1: string;
  text2: string;
  text3: string;
  border: string;
  subtleBg: string;
  accent: string;
  accentInk: string;
  accentSoft: string;
  linkColor: string;
  markBg: string;
  inlineCodeBg: string;
  inlineCodeFg: string;
  quoteBg: string;
  quoteBar: string;
  quoteBorder?: string;
  thBg: string;
  thFg: string;
  zebraBg: string;
  codeBg: string;
  codeBorder: string;
  codeFg: string;
  codeComment: string;
  codeKeyword: string;
  codeString: string;
  codeNumber: string;
  codeFunction: string;
  codeType: string;
  codeVar: string;
  bodyFont: string;
  headingFont: string;
  justifyBody: boolean;
  lineHeight: number;
  paperRadius: number;
  h1Variant: ReturnType<typeof getPoeticThemePreset>['typography']['h1Variant'];
  h2Variant: ReturnType<typeof getPoeticThemePreset>['typography']['h2Variant'];
  quoteVariant: ReturnType<typeof getPoeticThemePreset>['typography']['quoteVariant'];
  tableVariant: ReturnType<typeof getPoeticThemePreset>['typography']['tableVariant'];
  strongColor: string;
  callout: { note: string; tip: string; important: string; warning: string; caution: string };
  noFillPrint: boolean;
}

/** 根据目标诗境、极性与强调色解析完整导出视觉令牌 */
function resolveExportVisualTokens(
  uiSkin?: PoeticSkinId,
  explicitTheme?: 'light' | 'dark',
  uiAccent?: AccentColor,
): ExportVisualTokens {
  const { skin, polarity } = resolveExportSkinAndPolarity(uiSkin, explicitTheme);
  const preset = getPoeticThemePreset(skin);
  const isDark = polarity === 'dark';

  if (skin === 'nautical') {
    const accentMeta = EXPORT_ACCENT_MAP[resolveActiveExportAccent(uiAccent)];
    const accent = isDark ? accentMeta.dark : accentMeta.light;
    const accentInk = isDark ? accentMeta.inkDark : accentMeta.inkLight;
    const accentSoft = isDark ? accentMeta.softDark : accentMeta.softLight;
    return {
      skin,
      polarity,
      isDark,
      canvasBg: isDark ? '#151E26' : '#E3ECEE',
      paperBg: isDark ? '#1F2A35' : '#F6F9F9',
      text1: isDark ? '#EDF3F7' : '#0F232B',
      text2: isDark ? '#ABBBC8' : '#4A616A',
      text3: isDark ? '#8094A4' : '#596D75',
      border: isDark ? '#314252' : '#D3DEE0',
      subtleBg: isDark ? 'rgba(182,218,240,0.07)' : 'rgba(15,35,43,0.045)',
      accent,
      accentInk,
      accentSoft,
      linkColor: accent,
      markBg: isDark ? 'rgba(214,165,90,0.28)' : 'rgba(183,121,31,0.18)',
      inlineCodeBg: isDark ? 'rgba(237, 243, 247, 0.09)' : 'rgba(15, 35, 43, 0.065)',
      inlineCodeFg: isDark ? '#EDF3F7' : '#0F232B',
      quoteBg: isDark ? 'rgba(182,218,240,0.07)' : 'rgba(15,35,43,0.045)',
      quoteBar: accent,
      thBg: isDark ? 'rgba(182,218,240,0.07)' : 'rgba(15,35,43,0.045)',
      thFg: isDark ? '#ABBBC8' : '#4A616A',
      zebraBg: isDark ? 'rgba(255,255,255,0.02)' : 'rgba(15,35,43,0.02)',
      codeBg: isDark ? '#10171E' : '#EDF2F3',
      codeBorder: isDark ? '#2B3A48' : '#D3DEE0',
      codeFg: isDark ? '#E9F0F5' : '#132B35',
      codeComment: isDark ? '#728898' : '#768B94',
      codeKeyword: isDark ? '#E0B972' : '#8C6829',
      codeString: isDark ? '#8AD1AA' : '#1B8754',
      codeNumber: isDark ? '#E0B972' : '#A66D19',
      codeFunction: isDark ? '#88C2DE' : '#236E94',
      codeType: isDark ? '#88C2DE' : '#2B7FA8',
      codeVar: isDark ? '#EC7872' : '#C83E3B',
      bodyFont: EXPORT_SANS_FONT,
      headingFont: EXPORT_SANS_FONT,
      justifyBody: false,
      lineHeight: preset.typography.lineHeight,
      paperRadius: preset.typography.paperRadius,
      h1Variant: preset.typography.h1Variant,
      h2Variant: preset.typography.h2Variant,
      quoteVariant: preset.typography.quoteVariant,
      tableVariant: preset.typography.tableVariant,
      strongColor: isDark ? '#EDF3F7' : '#0F232B',
      callout: isDark
        ? { note: '#6EB8DA', tip: '#50CC91', important: '#A090DE', warning: '#E0AE60', caution: '#EC7872' }
        : preset.callout,
      noFillPrint: false,
    };
  }

  const pal = preset.exportPalette;
  const typ = preset.typography;
  return {
    skin,
    polarity,
    isDark,
    canvasBg: isDark ? preset.canvasBgDark : preset.canvasBg,
    paperBg: isDark ? preset.surfaceBgDark : preset.surfaceBg,
    text1: pal.text1,
    text2: pal.text2,
    text3: pal.text3,
    border: pal.border,
    subtleBg: pal.subtleBg,
    accent: preset.accent,
    accentInk: preset.accentInk,
    accentSoft: preset.accentSoft,
    linkColor: pal.linkColor,
    markBg: pal.markBg,
    inlineCodeBg: pal.inlineCodeBg,
    inlineCodeFg: pal.inlineCodeFg,
    quoteBg: pal.quoteBg,
    quoteBar: pal.quoteBar,
    quoteBorder: pal.quoteBorder,
    thBg: pal.thBg,
    thFg: pal.thFg,
    zebraBg: pal.zebraBg,
    codeBg: pal.codeBg,
    codeBorder: pal.codeBorder,
    codeFg: pal.codeFg,
    codeComment: pal.codeComment,
    codeKeyword: pal.codeKeyword,
    codeString: pal.codeString,
    codeNumber: pal.codeNumber,
    codeFunction: pal.codeFunction,
    codeType: pal.codeType,
    codeVar: pal.codeVar,
    bodyFont: typ.bodySerif ? EXPORT_SERIF_FONT : EXPORT_SANS_FONT,
    headingFont: typ.headingSerif ? EXPORT_SERIF_FONT : EXPORT_SANS_FONT,
    justifyBody: Boolean(typ.justifyBody),
    lineHeight: typ.lineHeight,
    paperRadius: typ.paperRadius,
    h1Variant: typ.h1Variant,
    h2Variant: typ.h2Variant,
    quoteVariant: typ.quoteVariant,
    tableVariant: typ.tableVariant,
    strongColor: typ.strongColor ?? pal.text1,
    callout: preset.callout,
    noFillPrint: Boolean(typ.noFillPrint),
  };
}

/** 根据诗境的标题、引用与表格变体生成出版级结构 CSS 片段 */
function buildPoeticVariantCss(v: ExportVisualTokens, isPrintPdf: boolean, isMobile: boolean): string {
  const parts: string[] = [];
  let h1Size = '30px';
  let h2Size = '22px';
  if (isPrintPdf) {
    h1Size = '22px';
    h2Size = '18px';
  } else if (isMobile) {
    h1Size = '23px';
    h2Size = '19px';
  }
  const tableFont = isPrintPdf ? '13px' : '14px';

  // H1 变体
  if (v.h1Variant === 'banner') {
    parts.push(`
  h1 {
    font-size: ${h1Size}; font-weight: 700; margin: 0 0 18px;
    background: ${v.accent}; color: ${v.accentInk};
    padding: ${isMobile ? '11px 14px' : '13px 18px'}; border-radius: 7px; border-bottom: 0;
  }`);
  } else if (v.h1Variant === 'centered-short-bar') {
    const barW = v.skin === 'column' ? '36px' : '52px';
    const barH = v.skin === 'column' ? '3.5px' : '3px';
    const titleColor = v.skin === 'lapis' ? '#26436C' : v.text1;
    parts.push(`
  h1 {
    font-size: ${h1Size}; font-weight: 700; margin: 0 0 20px; text-align: center;
    padding-bottom: 12px; border-bottom: 0; color: ${titleColor};
  }
  h1::after {
    content: ""; display: block; width: ${barW}; height: ${barH};
    margin: 10px auto 0; border-radius: 999px; background: ${v.accent};
  }`);
  } else if (v.h1Variant === 'centered-plain') {
    parts.push(`
  h1 {
    font-size: ${h1Size}; font-weight: 700; margin: 0 0 18px; text-align: center;
    padding-bottom: 4px; border-bottom: 0;
  }`);
  } else if (v.h1Variant === 'double-rule') {
    parts.push(`
  h1 {
    font-size: ${h1Size}; font-weight: 700; margin: 0 0 18px;
    padding-bottom: 10px; border-bottom: 4.5px double ${v.accent};
  }`);
  } else if (v.h1Variant === 'classic-frame') {
    parts.push(`
  h1 {
    font-size: ${h1Size}; font-weight: 700; margin: 0 0 18px; text-align: center;
    letter-spacing: 0.06em; padding: 10px 8px;
    border-top: 1.5px solid #C5B397; border-bottom: 1.5px solid #C5B397;
  }`);
  } else {
    parts.push(`
  h1 {
    font-size: ${h1Size}; font-weight: 700; margin: 0 0 16px;
    padding-bottom: 10px; border-bottom: 1px solid ${v.border};
  }`);
  }

  // H2 变体
  if (v.h2Variant === 'left-fade') {
    parts.push(`
  h2 {
    font-size: ${h2Size}; font-weight: 650; margin: 26px 0 10px; color: #26436C;
    border-bottom: 0; border-left: 4px solid ${v.accent};
    background: linear-gradient(90deg, rgba(72, 112, 172, 0.11), rgba(72, 112, 172, 0) 82%);
    padding: 5px 12px; border-radius: 0 6px 6px 0;
  }`);
  } else if (v.h2Variant === 'hash-prefix') {
    parts.push(`
  h2 {
    font-size: ${h2Size}; font-weight: 650; margin: 26px 0 10px;
    padding-bottom: 6px; border-bottom: 1px solid ${v.border};
  }
  h2::before { content: "# "; color: ${v.accent}; font-weight: 700; margin-right: 4px; }`);
  } else if (v.h2Variant === 'left-bar-underline') {
    parts.push(`
  h2 {
    font-size: ${h2Size}; font-weight: 650; margin: 26px 0 10px; color: ${v.accent};
    border-left: 4px solid ${v.accent}; border-bottom: 1px solid ${v.border};
    padding: 2px 0 6px 10px;
  }`);
  } else if (v.h2Variant === 'inline-red-underline') {
    parts.push(`
  h2 {
    display: table; max-width: 100%; table-layout: fixed; overflow-wrap: anywhere;
    font-size: ${h2Size}; font-weight: 650; margin: 26px 0 10px;
    padding-bottom: 3px; border-bottom: 2.5px solid ${v.accent};
  }`);
  } else if (v.h2Variant === 'left-bar') {
    parts.push(`
  h2 {
    font-size: ${h2Size}; font-weight: 650; margin: 26px 0 10px;
    border-bottom: 0; border-left: 3.5px solid ${v.accent}; padding: 1px 0 1px 10px;
  }`);
  } else if (v.h2Variant === 'brackets') {
    parts.push(`
  h2 { font-size: ${h2Size}; font-weight: 650; margin: 26px 0 10px; border-bottom: 0; padding-bottom: 0; }
  h2::before { content: "〔"; color: ${v.accent}; font-weight: 700; }
  h2::after { content: "〕"; color: ${v.accent}; font-weight: 700; }`);
  } else if (v.h2Variant === 'plain') {
    parts.push(`
  h2 { font-size: ${h2Size}; font-weight: 650; margin: 26px 0 10px; border-bottom: 0; padding-bottom: 0; }`);
  } else {
    parts.push(`
  h2 {
    font-size: ${h2Size}; font-weight: 650; margin: 26px 0 10px;
    padding-bottom: 6px; border-bottom: 1px solid ${v.border};
  }`);
  }

  // 引用块变体
  if (v.quoteVariant === 'theorem-box') {
    parts.push(`
  blockquote {
    margin: 12px 0; padding: 10px 14px;
    border: 1px solid ${v.quoteBorder || v.border}; border-left: 3.5px solid ${v.quoteBar};
    background: ${v.quoteBg}; color: ${v.text2}; border-radius: 4px;
    break-inside: avoid; page-break-inside: avoid;
  }`);
  } else if (v.quoteVariant === 'top-bottom-rule') {
    parts.push(`
  blockquote {
    margin: 12px 0; padding: 10px 14px;
    border-left: 0; border-top: 1px solid ${v.quoteBorder || v.border}; border-bottom: 1px solid ${v.quoteBorder || v.border};
    background: ${v.quoteBg}; color: ${v.text2}; border-radius: 0;
    break-inside: avoid; page-break-inside: avoid;
  }`);
  } else if (v.quoteVariant === 'plain-line') {
    parts.push(`
  blockquote {
    margin: 12px 0; padding: 8px 14px;
    border-left: 2.5px solid ${v.quoteBar}; background: transparent;
    color: ${v.text2}; border-radius: 0;
    break-inside: avoid; page-break-inside: avoid;
  }`);
  } else {
    parts.push(`
  blockquote {
    margin: 12px 0; padding: 8px 14px;
    border-left: 3px solid ${v.quoteBar}; background: ${v.quoteBg};
    color: ${v.text2}; border-radius: 0 8px 8px 0;
    break-inside: avoid; page-break-inside: avoid;
  }`);
  }

  // 表格变体
  if (v.tableVariant === 'three-line') {
    parts.push(`
  table { width: 100%; border-collapse: collapse; margin: 14px 0; font-size: ${tableFont}; font-variant-numeric: tabular-nums lining-nums; border: 0; border-top: 1.8px solid ${v.text1}; border-bottom: 1.8px solid ${v.text1}; }
  th, td { border: 0; padding: 7px 11px; text-align: left; vertical-align: top; }
  th { background: transparent; font-size: 12.5px; font-weight: 650; color: ${v.thFg}; border-bottom: 1px solid ${v.text1}; }
  tbody tr:nth-child(even) td { background: transparent; }`);
  } else if (v.tableVariant === 'no-vertical') {
    parts.push(`
  table { width: 100%; border-collapse: collapse; margin: 14px 0; font-size: ${tableFont}; font-variant-numeric: tabular-nums lining-nums; border: 0; border-top: 2px solid ${v.text1}; border-bottom: 2px solid ${v.text1}; }
  th, td { border: 0; border-bottom: 0.5px solid ${v.border}; padding: 7px 11px; text-align: left; vertical-align: top; }
  th { background: ${v.thBg}; font-size: 12.5px; font-weight: 600; color: ${v.thFg}; }
  tbody tr:nth-child(even) td { background: ${v.zebraBg}; }`);
  } else if (v.tableVariant === 'banner-header') {
    parts.push(`
  table { width: 100%; border-collapse: collapse; margin: 14px 0; font-size: ${tableFont}; font-variant-numeric: tabular-nums lining-nums; border: 0.5px solid ${v.border}; }
  th, td { border: 0.5px solid ${v.border}; padding: 7px 11px; text-align: left; vertical-align: top; }
  th { background: ${v.thBg}; font-size: 12.5px; font-weight: 600; color: ${v.thFg}; border-color: ${v.thBg}; }
  tbody tr:nth-child(even) td { background: ${v.zebraBg}; }`);
  } else if (v.tableVariant === 'plain') {
    parts.push(`
  table { width: 100%; border-collapse: collapse; margin: 14px 0; font-size: ${tableFont}; font-variant-numeric: tabular-nums lining-nums; border: 1px solid #BBBBBB; }
  th, td { border: 1px solid #BBBBBB; padding: 7px 11px; text-align: left; vertical-align: top; background: transparent; }
  th { font-size: 12.5px; font-weight: 650; color: ${v.thFg}; }`);
  } else {
    parts.push(`
  table { width: 100%; border-collapse: collapse; margin: 14px 0; font-size: ${tableFont}; font-variant-numeric: tabular-nums lining-nums; border: 0.5px solid ${v.border}; }
  th, td { border: 0.5px solid ${v.border}; padding: 7px 11px; text-align: left; vertical-align: top; }
  th { background: ${v.thBg}; font-size: 12.5px; font-weight: 600; color: ${v.thFg}; }
  tbody tr:nth-child(even) td { background: ${v.zebraBg}; }`);
  }

  // 全画幅统一约束表格容器与单元格折行，防止多列宽表撑出卡片或长图右边界
  parts.push(`
  .tableWrapper { width: 100%; max-width: 100%; overflow-x: hidden; }
  table { width: 100%; table-layout: fixed; }
  th, td { word-break: break-word; overflow-wrap: anywhere; }
  th { word-break: keep-all; overflow-wrap: anywhere; }`);

  // 分隔线诗境装饰（与阅读层一致）
  const hrOrnaments: Partial<Record<PoeticSkinId, string>> = { xuan: '❖', newsprint: '⁂', academic: '· · ·' };
  const hrOrnament = hrOrnaments[v.skin];
  if (hrOrnament) {
    const ornamentColor = v.skin === 'academic' ? v.text3 : v.accent;
    parts.push(`
  .doc-root hr { border: 0; height: auto; overflow: visible; text-align: center; line-height: 1; margin: 22px 0; }
  .doc-root hr::after { content: "${hrOrnament}"; color: ${ornamentColor}; letter-spacing: 0.6em; }`);
  }

  // 手机竖版（480px）长图窄幅进一步收敛表格字号与单元格内边距
  if (isMobile) {
    parts.push(`
  table { font-size: 12px; }
  th, td { padding: 5px 7px; }`);
  }

  return parts.join('\n');
}

/** 将 #RRGGBB 转为指定透明度的 rgba（导出不依赖 color-mix，兼容公众号内联样式） */
function hexAlpha(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** 按诗境五色提示块生成导出 CSS（无底色打印模式统一墨黑线框） */
function buildCalloutCss(v: ExportVisualTokens): string {
  return (['note', 'tip', 'important', 'warning', 'caution'] as const)
    .map((kind) => {
      const tone = v.callout[kind];
      let bg = hexAlpha(tone, v.isDark ? 0.11 : 0.09);
      if (v.noFillPrint) bg = 'transparent';
      const bar = v.noFillPrint ? '#555555' : tone;
      const title = v.noFillPrint ? '#111111' : tone;
      return `.ap-callout-${kind} { background: ${bg}; border-left-color: ${bar}; }
  .ap-callout-${kind} .ap-callout-header { color: ${title}; }`;
    })
    .join('\n  ');
}

/** 构建导出共享的高保真诗境排版样式表（覆盖全部 11 套古典诗境、A4 PDF 与桌面/手机长图画幅） */
export function buildExportStyles(
  theme: 'light' | 'dark',
  isPrintPdf: boolean,
  uiAccent?: AccentColor,
  uiSkin?: PoeticSkinId,
  layout: ExportPngLayout = 'desktop',
): string {
  const preserveSkinInPdf = Boolean(uiSkin);
  const effectiveTheme: 'light' | 'dark' = isPrintPdf && !preserveSkinInPdf ? 'light' : theme;
  const v = resolveExportVisualTokens(uiSkin, effectiveTheme, uiAccent);
  const isMobile = layout === 'mobile' && !isPrintPdf;

  let pageOuterBg = v.canvasBg;
  let paperBg = v.paperBg;
  if (isPrintPdf) {
    pageOuterBg = preserveSkinInPdf ? v.paperBg : '#FFFFFF';
    paperBg = preserveSkinInPdf ? v.paperBg : '#FFFFFF';
  }

  let docMaxWidth = '820px';
  let docMargin = '24px auto';
  let docPadding = '42px 44px 56px';
  let baseFontSize = '15.5px';
  let h3Size = '18.5px';
  let h4Size = '16.5px';
  let h5Size = '15.5px';
  let h6Size = '14.5px';
  if (isPrintPdf) {
    docMaxWidth = '100%';
    docMargin = '0 auto';
    docPadding = '0';
    baseFontSize = '13.5px';
    h3Size = '16px';
    h4Size = '14.5px';
    h5Size = '13.5px';
    h6Size = '13px';
  } else if (isMobile) {
    docMaxWidth = '480px';
    docMargin = '14px auto';
    docPadding = '26px 22px 34px';
    baseFontSize = '15px';
    h3Size = '17.5px';
    h4Size = '16px';
    h5Size = '15px';
    h6Size = '14px';
  }

  const markCss = v.noFillPrint
    ? `background: transparent; color: ${v.text1}; border-bottom: 1.5px dashed #333333; padding: 0 2px; border-radius: 0;`
    : `background: ${v.markBg}; color: ${v.text1}; padding: 0 3px; border-radius: 3px;`;

  const calloutCss = buildCalloutCss(v);

  return `
  ${isPrintPdf ? `@page { size: A4 portrait; margin: 16mm 15mm; background: ${pageOuterBg}; }` : ''}
  * {
    box-sizing: border-box;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  html, body {
    margin: 0;
    padding: 0;
    background: ${pageOuterBg};
  }
  html, body, .export-stage, .doc-root {
    color: ${v.text1};
    font-family: ${v.bodyFont};
    font-size: ${baseFontSize};
    line-height: ${v.lineHeight};
    -webkit-font-smoothing: antialiased;
    word-wrap: break-word;
    overflow-wrap: break-word;
  }
  .export-stage {
    overflow-x: hidden;
  }
  .doc-root {
    width: 100%;
    max-width: ${docMaxWidth};
    margin: ${docMargin};
    padding: ${docPadding};
    background: ${paperBg};
    ${isPrintPdf ? '' : `border-radius: ${v.paperRadius}px; border: 1px solid ${v.border}; overflow-x: hidden;`}
  }
  h1, h2, h3, h4, h5, h6 {
    color: ${v.text1};
    font-family: ${v.headingFont};
    line-height: 1.32;
    break-after: avoid;
    page-break-after: avoid;
  }
  ${buildPoeticVariantCss(v, isPrintPdf, isMobile)}
  h3 { font-size: ${h3Size}; font-weight: 600; margin: 18px 0 8px;${v.skin === 'lapis' ? ' color: #26436C;' : ''} }
  h4 { font-size: ${h4Size}; font-weight: 600; margin: 14px 0 6px; }
  h5 { font-size: ${h5Size}; font-weight: 600; margin: 12px 0 4px; color: ${v.text2}; }
  h6 { font-size: ${h6Size}; font-weight: 600; margin: 10px 0 4px; color: ${v.text2}; letter-spacing: 0.04em; }
  p { margin: 0 0 11px; ${v.justifyBody ? 'text-align: justify; text-justify: inter-character;' : ''} }
  ${v.justifyBody ? 'blockquote p, li p, td p, th p { text-align: left; }' : ''}
  p:empty::before { content: "\\200B"; }
  a { color: ${v.linkColor}; text-decoration: underline; word-break: break-all; }
  strong { font-weight: 700; color: ${v.strongColor}; }
  em { font-style: normal; -webkit-text-emphasis: filled dot; text-emphasis: filled dot; -webkit-text-emphasis-position: under; text-emphasis-position: under right; }
  mark { ${markCss} }
  kbd { display: inline-block; padding: 1px 6px; font-family: "DIN Alternate", "Bahnschrift", ui-monospace, monospace; font-size: 0.84em; border: 1px solid ${v.border}; border-radius: 4px; background: ${v.subtleBg}; color: ${v.text2}; }
  code { font-family: ${EXPORT_MONO_FONT}; font-size: 0.88em; background: ${v.inlineCodeBg}; color: ${v.inlineCodeFg}; padding: 1px 5px; border-radius: 4px; overflow-wrap: anywhere; word-break: break-word; }
  pre {
    background: ${v.codeBg};
    border: 1px solid ${v.codeBorder};
    border-radius: ${v.noFillPrint ? '4px' : '10px'};
    padding: ${isMobile ? '11px 12px' : '13px 16px'};
    margin: 14px 0;
    white-space: pre-wrap;
    word-break: break-word;
    overflow-wrap: anywhere;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  pre code { background: transparent; border: 0; padding: 0; color: ${v.codeFg}; font-size: ${isMobile ? '12px' : '12.5px'}; line-height: 1.65; }
  .ap-code-line { display: block; padding-left: 2ch; text-indent: -2ch; }
  .ap-code-line:empty::after { content: "\\200B"; }
  .hljs-comment, .hljs-quote, .hljs-meta { color: ${v.codeComment}; font-style: italic; }
  .hljs-keyword, .hljs-selector-tag, .hljs-subst { color: ${v.codeKeyword}; font-weight: 500; }
  .hljs-string, .hljs-regexp { color: ${v.codeString}; }
  .hljs-number, .hljs-literal, .hljs-attr { color: ${v.codeNumber}; }
  .hljs-title, .hljs-section, .hljs-name { color: ${v.codeFunction}; }
  .hljs-type, .hljs-built_in, .hljs-class { color: ${v.codeType}; }
  .hljs-variable, .hljs-tag, .hljs-attribute { color: ${v.codeVar}; }
  .hljs-addition { color: ${v.codeString}; ${v.noFillPrint ? 'text-decoration: underline;' : `background: ${hexAlpha(v.codeString, v.isDark ? 0.18 : 0.14)};`} }
  .hljs-deletion { color: ${v.codeVar}; ${v.noFillPrint ? 'text-decoration: line-through;' : `background: ${hexAlpha(v.codeVar, v.isDark ? 0.18 : 0.14)};`} }
  .ap-code-line .hljs-addition, .ap-code-line .hljs-deletion { background: transparent; }
  ${v.noFillPrint ? '' : `.ap-code-line:has(> .hljs-addition) { background: ${hexAlpha(v.codeString, v.isDark ? 0.18 : 0.14)}; border-radius: 2px; }\n  .ap-code-line:has(> .hljs-deletion) { background: ${hexAlpha(v.codeVar, v.isDark ? 0.18 : 0.14)}; border-radius: 2px; }`}
  blockquote p:last-child { margin-bottom: 0; }
  .ap-callout { margin: 12px 0; padding: 10px 14px; border-radius: ${v.noFillPrint ? '4px' : '8px'}; border: 1px solid ${v.border}; border-left-width: 3px; break-inside: avoid; page-break-inside: avoid; }
  .ap-callout-header { display: flex; align-items: center; gap: 6px; font-size: 12.5px; font-weight: 650; margin-bottom: 4px; }
  .ap-callout-icon { flex-shrink: 0; }
  ${calloutCss}
  .ap-frontmatter-card { margin: 0 0 16px; padding: 8px 12px; border-radius: ${v.noFillPrint ? '4px' : '9px'}; background: ${v.subtleBg}; border: 1px solid ${v.border}; }
  .ap-fm-list { display: flex; flex-wrap: wrap; gap: 6px 10px; }
  .ap-fm-pill { display: inline-flex; gap: 5px; padding: 2px 8px; border-radius: 4px; background: ${paperBg}; border: 1px solid ${v.border}; font-size: 12px; }
  .ap-fm-key { color: ${v.text3}; font-weight: 600; }
  .ap-details-block { margin: 12px 0; padding: 8px 12px; border-radius: 8px; border: 1px solid ${v.border}; background: ${v.subtleBg}; }
  .ap-details-block > summary { font-weight: 600; cursor: pointer; }
  .ap-math-block { margin: 14px 0; padding: 12px; border-radius: 8px; background: ${v.subtleBg}; text-align: center; overflow-x: auto; }
  .ap-mermaid-export { margin: 14px 0; padding: 14px; border-radius: 10px; border: 1px solid ${v.border}; background: ${paperBg}; text-align: center; max-width: 100%; overflow: hidden; break-inside: avoid; page-break-inside: avoid; }
  .ap-mermaid-export svg { max-width: 100%; height: auto; }
  .ap-inline-toc { margin: 12px 0; padding: 10px 14px; border-radius: 8px; background: ${v.subtleBg}; border: 1px solid ${v.border}; }
  .ap-inline-toc-title { font-size: 12px; font-weight: 600; color: ${v.text2}; margin-bottom: 6px; }
  .ap-inline-toc ul { list-style: none; padding-left: 0; margin: 4px 0 0; }
  .ap-inline-toc-item { margin: 2px 0; font-size: 13px; }
  .ap-inline-toc a { color: ${v.text2}; text-decoration: none; }
  .ap-inline-toc-l2 { padding-left: 12px; }
  .ap-inline-toc-l3 { padding-left: 24px; }
  .ap-inline-toc-l4 { padding-left: 36px; }
  .ap-inline-toc-l5 { padding-left: 48px; }
  .ap-inline-toc-l6 { padding-left: 60px; }
  .ap-footnotes { margin-top: 24px; font-size: 12.5px; color: ${v.text2}; }
  hr { border: 0; border-top: 1px solid ${v.border}; margin: 18px 0; }
  ul, ol { margin: 6px 0 12px; padding-left: 22px; }
  li { margin: 4px 0; }
  li p { margin: 0; }
  ul ul { list-style: circle; }
  ul ul ul { list-style: square; }
  li::marker { color: ${v.text3}; }
  blockquote blockquote { margin: 8px 0; padding: 2px 0 2px 12px; background: transparent; border: 0; border-left: 2px solid ${v.border}; border-radius: 0; }
  ul[data-type="taskList"] { list-style: none; padding-left: 0; }
  ul[data-type="taskList"] li { display: flex; align-items: flex-start; gap: 8px; margin: 5px 0; }
  ul[data-type="taskList"] li > label { display: inline-flex; align-items: center; margin-top: 3px; flex-shrink: 0; }
  ul[data-type="taskList"] li > div { flex: 1; min-width: 0; }
  ul[data-type="taskList"] li[data-checked="true"] > div { color: ${v.text3}; text-decoration: line-through; }
  .pdf-cb { display: inline-flex; align-items: center; justify-content: center; width: 14px; height: 14px; border-radius: 3.5px; border: 1.5px solid ${v.text3}; background: ${paperBg}; color: ${v.accentInk}; font-size: 10px; font-weight: 700; line-height: 1; }
  .pdf-cb-checked { background: ${v.accent}; border-color: ${v.accent}; }
  thead { display: table-header-group; }
  tr { break-inside: avoid; page-break-inside: avoid; }
  img { display: block; max-width: 100%; ${isPrintPdf ? 'max-height: 220mm;' : ''} height: auto; object-fit: contain; margin: 10px 0; border-radius: 6px; border: 1px solid ${v.border}; break-inside: avoid; page-break-inside: avoid; }
  img[data-align="center"] { margin-left: auto; margin-right: auto; }
  img[data-align="right"] { margin-left: auto; margin-right: 0; }
  p[data-align="center"] > img:only-child { margin-left: auto; margin-right: auto; }
  p[data-align="right"] > img:only-child { margin-left: auto; margin-right: 0; }
  p[data-align] img:not(:only-child), p:has(img + img) img, p:has(a + a) img { display: inline-block; vertical-align: middle; margin: 3px 3px; border-radius: 4px; border: 0; background: transparent; }
  .ap-img-figure { margin: 12px 0; padding: 0; break-inside: avoid; page-break-inside: avoid; }
  .ap-img-figure img { margin-bottom: 4px; }
  .ap-img-figure figcaption { font-size: 12px; color: ${v.text3}; text-align: center; line-height: 1.5; }
  .ap-img-figure[data-align="left"] figcaption { text-align: left; }
  .ap-img-figure[data-align="right"] figcaption { text-align: right; }
  `;
}

/**
 * 同步构建标准浅色 A4 打印 HTML（保持与既有契约与单测 100% 兼容）。
 */
export function buildPrintableDocHtml(
  title: string,
  markdown: string,
  imageDataMap: Record<string, string> = {},
): string {
  const safeTitle = escapeHtml(title || 'Document');
  const rawBody = markdownToHtml(markdown || '', {
    resolveImageSrc: (src) => imageDataMap[src] || src,
  });
  const bodyHtml = applyStaticTableAlignments(renderStaticCheckboxes(rawBody));

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${safeTitle}</title>
<style>
${buildExportStyles('light', true)}
</style>
</head>
<body>
  <main class="doc-root">${bodyHtml}</main>
</body>
</html>`;
}

export interface EnhancedExportOptions {
  title: string;
  markdown: string;
  imageDataMap?: Record<string, string>;
  theme?: 'light' | 'dark';
  uiSkin?: PoeticSkinId;
  uiAccent?: AccentColor;
  layout?: ExportPngLayout;
  lang?: 'zh' | 'en';
  mode: 'pdf' | 'html' | 'clipboard-rich';
}

/**
 * 为「复制带格式富文本」写入完整诗境行内样式：
 * 将伪元素前缀/后缀（如松烟点绛 `〔 〕`、茂林修竹 `# `、雨过天青/红炉点雪居中短横条）实化为内联节点，
 * 保障粘贴至微信公众号后台、Word、飞书与邮件客户端时样式 100% 不丢失。
 */
export function buildClipboardRichHtml(
  bodyHtml: string,
  extraMathCss: string,
  uiSkin?: PoeticSkinId,
  theme?: 'light' | 'dark',
  uiAccent?: AccentColor,
): string {
  if (typeof document === 'undefined') {
    return bodyHtml;
  }
  const v = resolveExportVisualTokens(uiSkin, theme, uiAccent);
  const tpl = document.createElement('template');
  tpl.innerHTML = bodyHtml;
  const root = tpl.content;

  const appendStyle = (el: Element, cssText: string) => {
    const prev = el.getAttribute('style');
    el.setAttribute('style', prev ? `${prev};${cssText}` : cssText);
  };

  // 一级标题按诗境变体内联编译（居中短横条实化为块级 span 兼容微信）
  root.querySelectorAll('h1').forEach((el) => {
    const base = `font-family:${v.headingFont};font-size:24px;font-weight:700;line-height:1.35;margin:0 0 16px;`;
    if (v.h1Variant === 'banner') {
      appendStyle(
        el,
        `${base}background:${v.accent};color:${v.accentInk};padding:12px 16px;border-radius:7px`,
      );
    } else if (v.h1Variant === 'double-rule') {
      appendStyle(el, `${base}color:${v.text1};padding-bottom:8px;border-bottom:4px double ${v.accent}`);
    } else if (v.h1Variant === 'classic-frame') {
      appendStyle(
        el,
        `${base}color:${v.text1};text-align:center;letter-spacing:0.06em;padding:10px 8px;border-top:1.5px solid #C5B397;border-bottom:1.5px solid #C5B397`,
      );
    } else if (v.h1Variant === 'centered-short-bar') {
      const titleColor = v.skin === 'lapis' ? '#26436C' : v.text1;
      const barW = v.skin === 'column' ? '36px' : '52px';
      const barH = v.skin === 'column' ? '3.5px' : '3px';
      appendStyle(el, `${base}color:${titleColor};text-align:center;padding-bottom:8px`);
      const bar = document.createElement('span');
      bar.setAttribute(
        'style',
        `display:block;width:${barW};height:${barH};background:${v.accent};border-radius:999px;margin:8px auto 0`,
      );
      el.appendChild(bar);
    } else if (v.h1Variant === 'centered-plain') {
      appendStyle(el, `${base}color:${v.text1};text-align:center`);
    } else {
      appendStyle(el, `${base}color:${v.text1};padding-bottom:8px;border-bottom:1px solid ${v.border}`);
    }
  });

  // 二级标题按诗境变体内联编译，伪元素符号转实节点防公众号后台剥离
  root.querySelectorAll('h2').forEach((el) => {
    const base = `font-family:${v.headingFont};font-size:19px;font-weight:650;line-height:1.38;margin:22px 0 10px;`;
    if (v.h2Variant === 'left-fade') {
      appendStyle(
        el,
        `${base}color:#26436C;border-left:4px solid ${v.accent};background:${v.quoteBg};padding:5px 12px;border-radius:0 6px 6px 0`,
      );
    } else if (v.h2Variant === 'hash-prefix') {
      appendStyle(el, `${base}color:${v.text1};padding-bottom:5px;border-bottom:1px solid ${v.border}`);
      const prefix = document.createElement('span');
      prefix.setAttribute('style', `color:${v.accent};font-weight:700;margin-right:4px`);
      prefix.textContent = '# ';
      el.insertBefore(prefix, el.firstChild);
    } else if (v.h2Variant === 'left-bar-underline') {
      appendStyle(
        el,
        `${base}color:${v.accent};border-left:4px solid ${v.accent};border-bottom:1px solid ${v.border};padding:2px 0 6px 10px`,
      );
    } else if (v.h2Variant === 'inline-red-underline') {
      appendStyle(
        el,
        `${base}color:${v.text1};display:inline-block;padding-bottom:3px;border-bottom:2.5px solid ${v.accent}`,
      );
    } else if (v.h2Variant === 'left-bar') {
      appendStyle(el, `${base}color:${v.text1};border-left:3.5px solid ${v.accent};padding:1px 0 1px 10px`);
    } else if (v.h2Variant === 'brackets') {
      appendStyle(el, `${base}color:${v.text1}`);
      const leftBracket = document.createElement('span');
      leftBracket.setAttribute('style', `color:${v.accent};font-weight:700`);
      leftBracket.textContent = '〔';
      const rightBracket = document.createElement('span');
      rightBracket.setAttribute('style', `color:${v.accent};font-weight:700`);
      rightBracket.textContent = '〕';
      el.insertBefore(leftBracket, el.firstChild);
      el.appendChild(rightBracket);
    } else if (v.h2Variant === 'plain') {
      appendStyle(el, `${base}color:${v.text1}`);
    } else {
      appendStyle(el, `${base}color:${v.text1};padding-bottom:5px;border-bottom:1px solid ${v.border}`);
    }
  });

  root.querySelectorAll('h3').forEach((el) => {
    const color = v.skin === 'lapis' ? '#26436C' : v.text1;
    appendStyle(
      el,
      `font-family:${v.headingFont};font-size:17.5px;font-weight:600;line-height:1.4;margin:16px 0 8px;color:${color}`,
    );
  });
  root.querySelectorAll('h4').forEach((el) => {
    appendStyle(el, `font-family:${v.headingFont};font-size:16px;font-weight:600;line-height:1.4;margin:14px 0 6px;color:${v.text1}`);
  });
  root.querySelectorAll('h5').forEach((el) => {
    appendStyle(el, `font-family:${v.headingFont};font-size:15px;font-weight:600;line-height:1.4;margin:12px 0 4px;color:${v.text2}`);
  });
  root.querySelectorAll('h6').forEach((el) => {
    appendStyle(el, `font-family:${v.headingFont};font-size:14px;font-weight:600;line-height:1.4;margin:10px 0 4px;color:${v.text2};letter-spacing:0.04em`);
  });

  root.querySelectorAll('p').forEach((el) => {
    const inFlowBlock = Boolean(el.closest('blockquote, li, td, th'));
    const explicitAlign = el.getAttribute('data-align');
    let alignCss = '';
    if (explicitAlign === 'left' || explicitAlign === 'center' || explicitAlign === 'right') {
      alignCss = `;text-align:${explicitAlign}`;
    } else if (v.justifyBody && !inFlowBlock) {
      alignCss = ';text-align:justify;text-justify:inter-character';
    }
    appendStyle(el, `margin:0 0 11px;color:${v.text1};line-height:${v.lineHeight}${alignCss}`);
  });

  root.querySelectorAll('a').forEach((el) => {
    appendStyle(el, `color:${v.linkColor};text-decoration:underline`);
  });

  root.querySelectorAll('strong').forEach((el) => {
    appendStyle(el, `font-weight:700;color:${v.strongColor}`);
  });
  root.querySelectorAll('em').forEach((el) => {
    appendStyle(el, 'font-style:normal;-webkit-text-emphasis:filled dot;text-emphasis:filled dot;text-emphasis-position:under right');
  });

  root.querySelectorAll('pre').forEach((el) => {
    const bgCss = v.noFillPrint ? 'transparent' : v.codeBg;
    appendStyle(
      el,
      `background:${bgCss};color:${v.codeFg};border:1px solid ${v.codeBorder};border-radius:${v.noFillPrint ? '4px' : '8px'};padding:12px 14px;margin:12px 0;font-family:${EXPORT_MONO_FONT};font-size:12.5px;line-height:1.6;white-space:pre-wrap`,
    );
  });
  root.querySelectorAll('code').forEach((el) => {
    if (!el.closest('pre')) {
      appendStyle(
        el,
        `background:${v.inlineCodeBg};color:${v.inlineCodeFg};padding:1px 5px;border-radius:4px;font-family:${EXPORT_MONO_FONT};font-size:0.88em`,
      );
    } else {
      appendStyle(el, `background:transparent;color:${v.codeFg};padding:0;font-family:${EXPORT_MONO_FONT}`);
    }
  });
  root.querySelectorAll('blockquote').forEach((el) => {
    if (v.quoteVariant === 'theorem-box') {
      appendStyle(
        el,
        `margin:12px 0;padding:10px 14px;border:1px solid ${v.quoteBorder || v.border};border-left:3.5px solid ${v.quoteBar};background:${v.quoteBg};color:${v.text2};border-radius:4px`,
      );
    } else if (v.quoteVariant === 'top-bottom-rule') {
      appendStyle(
        el,
        `margin:12px 0;padding:10px 14px;border-top:1px solid ${v.quoteBorder || v.border};border-bottom:1px solid ${v.quoteBorder || v.border};background:${v.quoteBg};color:${v.text2}`,
      );
    } else if (v.quoteVariant === 'plain-line') {
      appendStyle(
        el,
        `margin:12px 0;padding:8px 14px;border-left:2.5px solid ${v.quoteBar};background:transparent;color:${v.text2}`,
      );
    } else {
      appendStyle(
        el,
        `margin:12px 0;padding:8px 14px;border-left:3px solid ${v.quoteBar};background:${v.quoteBg};color:${v.text2};border-radius:0 6px 6px 0`,
      );
    }
  });
  // 嵌套引用去掉外框与底色，仅保留左细线（与阅读层保持一致）
  root.querySelectorAll('blockquote blockquote').forEach((el) => {
    el.setAttribute(
      'style',
      `margin:8px 0;padding:2px 0 2px 12px;background:transparent;border:0;border-left:2px solid ${v.border};color:${v.text2}`,
    );
  });
  // 分隔线诗境装饰实化为居中文本节点（防公众号剥离伪元素）
  const richHrOrnaments: Partial<Record<PoeticSkinId, string>> = {
    xuan: '❖',
    newsprint: '⁂',
    academic: '· · ·',
  };
  const richHrGlyph = richHrOrnaments[v.skin];
  if (richHrGlyph) {
    const glyphColor = v.skin === 'academic' ? v.text3 : v.accent;
    root.querySelectorAll('hr').forEach((el) => {
      const p = document.createElement('p');
      p.setAttribute(
        'style',
        `margin:18px 0;text-align:center;color:${glyphColor};letter-spacing:0.6em;line-height:1`,
      );
      p.textContent = richHrGlyph;
      el.replaceWith(p);
    });
  }

  // 表格按诗境变体内联编译（支持学术三线表、沧海反白表头与副刊无竖线表）
  root.querySelectorAll('table').forEach((el) => {
    if (v.tableVariant === 'three-line') {
      appendStyle(
        el,
        `width:100%;border-collapse:collapse;margin:12px 0;font-size:13px;border-top:1.8px solid ${v.text1};border-bottom:1.8px solid ${v.text1}`,
      );
    } else if (v.tableVariant === 'no-vertical') {
      appendStyle(
        el,
        `width:100%;border-collapse:collapse;margin:12px 0;font-size:13px;border-top:2px solid ${v.text1};border-bottom:2px solid ${v.text1}`,
      );
    } else if (v.tableVariant === 'plain') {
      appendStyle(el, 'width:100%;border-collapse:collapse;margin:12px 0;font-size:13px;border:1px solid #BBBBBB');
    } else {
      appendStyle(
        el,
        `width:100%;border-collapse:collapse;margin:12px 0;font-size:13px;border:1px solid ${v.border}`,
      );
    }
  });
  root.querySelectorAll('th').forEach((el) => {
    if (v.tableVariant === 'three-line') {
      appendStyle(
        el,
        `padding:7px 10px;background:transparent;color:${v.thFg};font-weight:650;border-bottom:1px solid ${v.text1}`,
      );
    } else if (v.tableVariant === 'no-vertical') {
      appendStyle(
        el,
        `padding:7px 10px;background:${v.thBg};color:${v.thFg};font-weight:600;border-bottom:1px solid ${v.border}`,
      );
    } else if (v.tableVariant === 'plain') {
      appendStyle(el, `border:1px solid #BBBBBB;padding:6px 10px;background:transparent;color:${v.thFg};font-weight:650`);
    } else {
      appendStyle(
        el,
        `border:1px solid ${v.tableVariant === 'banner-header' ? v.thBg : v.border};padding:7px 10px;background:${v.thBg};color:${v.thFg};font-weight:600`,
      );
    }
  });
  root.querySelectorAll('td').forEach((el) => {
    if (v.tableVariant === 'three-line') {
      appendStyle(el, `padding:6px 10px;vertical-align:top;color:${v.text1}`);
    } else if (v.tableVariant === 'no-vertical') {
      appendStyle(el, `padding:6px 10px;vertical-align:top;border-bottom:0.5px solid ${v.border};color:${v.text1}`);
    } else if (v.tableVariant === 'plain') {
      appendStyle(el, `border:1px solid #BBBBBB;padding:6px 10px;vertical-align:top;color:${v.text1}`);
    } else {
      appendStyle(el, `border:1px solid ${v.border};padding:6px 10px;vertical-align:top;color:${v.text1}`);
    }
  });

  root.querySelectorAll('mark').forEach((el) => {
    if (v.noFillPrint) {
      appendStyle(el, `background:transparent;color:${v.text1};border-bottom:1.5px dashed #333333;padding:0 2px`);
    } else {
      appendStyle(el, `background:${v.markBg};color:${v.text1};padding:0 3px;border-radius:3px`);
    }
  });
  root.querySelectorAll('kbd').forEach((el) => {
    appendStyle(
      el,
      `display:inline-block;padding:1px 5px;font-size:12px;font-family:${EXPORT_MONO_FONT};color:${v.text2};background:${v.subtleBg};border:1px solid ${v.border};border-bottom-width:2px;border-radius:4px`,
    );
  });
  root.querySelectorAll('ul[data-type="taskList"]').forEach((el) => {
    appendStyle(el, 'list-style:none;padding-left:0;margin:8px 0');
  });
  root.querySelectorAll('li[data-type="taskItem"]').forEach((el) => {
    appendStyle(el, 'display:flex;align-items:flex-start;gap:6px;margin:4px 0');
  });
  root.querySelectorAll('.pdf-cb').forEach((el) => {
    const isChecked = el.classList.contains('pdf-cb-checked');
    if (isChecked) {
      appendStyle(
        el,
        `display:inline-block;width:14px;height:14px;line-height:13px;text-align:center;border-radius:3px;border:1px solid ${v.accent};background:${v.accent};color:${v.accentInk};font-size:10px;font-weight:700;vertical-align:middle;margin-right:4px`,
      );
    } else {
      if (!el.textContent?.trim()) {
        el.textContent = '☐';
      }
      appendStyle(
        el,
        `display:inline-block;width:14px;height:14px;line-height:13px;text-align:center;color:${v.text3};font-size:13px;vertical-align:middle;margin-right:4px`,
      );
    }
  });
  root.querySelectorAll('.ap-frontmatter-card').forEach((el) => {
    appendStyle(
      el,
      `margin:0 0 14px;padding:10px 14px;border-radius:8px;background:${v.subtleBg};border:1px solid ${v.border};font-size:12.5px`,
    );
  });
  root.querySelectorAll('.ap-fm-row').forEach((el) => {
    appendStyle(el, 'display:flex;gap:8px;padding:2px 0;align-items:baseline');
  });
  root.querySelectorAll('.ap-fm-key').forEach((el) => {
    appendStyle(el, `min-width:72px;color:${v.text3};font-weight:600`);
  });
  root.querySelectorAll('.ap-fm-pill').forEach((el) => {
    appendStyle(
      el,
      `display:inline-block;padding:1px 7px;margin:0 4px 2px 0;border-radius:999px;background:${v.accentSoft};color:${v.accent};font-size:11.5px`,
    );
  });
  root.querySelectorAll('.ap-details-block').forEach((el) => {
    appendStyle(
      el,
      `margin:12px 0;padding:10px 14px;border-radius:8px;border:1px solid ${v.border};background:${v.subtleBg}`,
    );
  });
  root.querySelectorAll('.ap-details-block > summary').forEach((el) => {
    appendStyle(el, `font-weight:600;color:${v.text1};margin-bottom:6px`);
  });
  root.querySelectorAll('.ap-inline-toc').forEach((el) => {
    appendStyle(
      el,
      `margin:12px 0;padding:10px 14px;border-radius:8px;border:1px solid ${v.border};background:${v.subtleBg};font-size:13px`,
    );
  });
  root.querySelectorAll('img[data-align="center"]').forEach((el) => {
    appendStyle(el, 'display:block;margin-left:auto;margin-right:auto');
  });
  root.querySelectorAll('img[data-align="right"]').forEach((el) => {
    appendStyle(el, 'display:block;margin-left:auto;margin-right:0');
  });
  root.querySelectorAll('img[data-align="left"]').forEach((el) => {
    appendStyle(el, 'display:block;margin-left:0;margin-right:auto');
  });
  root.querySelectorAll('.ap-img-figure').forEach((fig) => {
    const align = fig.getAttribute('data-align') || 'center';
    let textAlign = 'center';
    if (align === 'left') textAlign = 'left';
    else if (align === 'right') textAlign = 'right';
    const caption = fig.querySelector('figcaption');
    if (caption) {
      appendStyle(caption, `font-size:12px;color:${v.text3};text-align:${textAlign};margin-top:4px`);
    }
  });

  const calloutKinds = ['note', 'tip', 'important', 'warning', 'caution'] as const;
  root.querySelectorAll('.ap-callout').forEach((el) => {
    const kind = calloutKinds.find((k) => el.classList.contains(`ap-callout-${k}`)) ?? 'note';
    const tone = v.callout[kind];
    let calloutBg = hexAlpha(tone, v.isDark ? 0.11 : 0.09);
    if (v.noFillPrint) calloutBg = 'transparent';
    const calloutBar = v.noFillPrint ? '#555555' : tone;
    const calloutTitle = v.noFillPrint ? v.text1 : tone;
    appendStyle(
      el,
      `margin:12px 0;padding:10px 14px;border-radius:${v.noFillPrint ? '4px' : '8px'};background:${calloutBg};border:1px solid ${v.border};border-left:3.5px solid ${calloutBar}`,
    );
    const header = el.querySelector('.ap-callout-header');
    if (header) {
      appendStyle(header, `font-size:12.5px;font-weight:700;color:${calloutTitle};margin-bottom:4px`);
    }
  });

  const hljsColors: Record<string, string> = {
    'hljs-comment': `color:${v.codeComment};font-style:italic`,
    'hljs-quote': `color:${v.codeComment};font-style:italic`,
    'hljs-keyword': `color:${v.codeKeyword};font-weight:500`,
    'hljs-string': `color:${v.codeString}`,
    'hljs-number': `color:${v.codeNumber}`,
    'hljs-literal': `color:${v.codeNumber}`,
    'hljs-title': `color:${v.codeFunction}`,
    'hljs-type': `color:${v.codeType}`,
    'hljs-built_in': `color:${v.codeType}`,
    'hljs-variable': `color:${v.codeVar}`,
    'hljs-attr': `color:${v.codeNumber}`,
    'hljs-addition': v.noFillPrint
      ? `color:${v.codeString};text-decoration:underline`
      : `color:${v.codeString};background:${hexAlpha(v.codeString, v.isDark ? 0.18 : 0.14)}`,
    'hljs-deletion': v.noFillPrint
      ? `color:${v.codeVar};text-decoration:line-through`
      : `color:${v.codeVar};background:${hexAlpha(v.codeVar, v.isDark ? 0.18 : 0.14)}`,
  };
  root.querySelectorAll('span[class*="hljs-"]').forEach((el) => {
    for (const [cls, colorCss] of Object.entries(hljsColors)) {
      if (el.classList.contains(cls)) {
        appendStyle(el, colorCss);
        break;
      }
    }
  });

  const wrap = document.createElement('div');
  wrap.appendChild(root);
  const styleBlock = extraMathCss ? `<style>${extraMathCss}</style>` : '';
  const needsPaperBg = v.paperBg !== '#FFFFFF' && !v.noFillPrint;
  const wrapperBgCss = needsPaperBg ? `background:${v.paperBg};padding:18px 20px;border-radius:${v.paperRadius}px;` : '';
  return `${styleBlock}<section style="${wrapperBgCss}font-family:${v.bodyFont};color:${v.text1};line-height:${v.lineHeight};font-size:15px;">${wrap.innerHTML}</section>`;
}

/** 内部共享：按需预加载冷门语言、预渲染 Mermaid 与 KaTeX，产出干净的正文 HTML 与内联公式 CSS */
async function renderEnhancedExportParts(options: {
  markdown: string;
  imageDataMap: Record<string, string>;
  theme: 'light' | 'dark';
  uiSkin?: PoeticSkinId;
  lang?: 'zh' | 'en';
  wrapCodeLines?: boolean;
}): Promise<{ bodyHtml: string; extraMathCss: string }> {
  const { markdown, imageDataMap, theme, uiSkin, lang, wrapCodeLines = false } = options;
  const { ensureDocumentCodeLanguages, highlightCodeToHtml, wrapCodeHtmlIntoLines } = await import(
    '@/services/codeHighlight'
  );
  await ensureDocumentCodeLanguages(markdown);

  let bodyHtml = markdownToHtml(markdown || '', {
    addHeadingIds: true,
    renderImageCaptions: true,
    lang,
    resolveImageSrc: (src) => imageDataMap[src] || src,
    highlightCode: (code, codeLang) => {
      const highlighted = highlightCodeToHtml(code, codeLang);
      if (!wrapCodeLines || codeLang.toLowerCase() === 'mermaid') {
        return highlighted;
      }
      return wrapCodeHtmlIntoLines(highlighted);
    },
  });
  bodyHtml = applyStaticTableAlignments(renderStaticCheckboxes(bodyHtml));

  // 按需预渲染 Mermaid 矢量图（按目标诗境与极性着色，回调替换防 `$` 误展开）
  if (/language-mermaid/i.test(bodyHtml)) {
    const { renderMermaidToSvg } = await import('@/services/mermaidRender');
    const matches = Array.from(
      bodyHtml.matchAll(/<pre><code class="language-mermaid">([\s\S]*?)<\/code><\/pre>/gi),
    );
    for (const m of matches) {
      const src = decodeBasicHtmlEntities(m[1] || '');
      const rendered = await renderMermaidToSvg(src, theme, uiSkin);
      if (rendered.svg) {
        const replacement = `<div class="ap-mermaid-export">${rendered.svg}</div>`;
        bodyHtml = bodyHtml.replace(m[0], () => replacement);
      }
    }
  }

  // 按需预渲染 KaTeX 数学公式并按需提取内联 woff2 数学字体样式表
  let extraMathCss = '';
  const hasMath =
    bodyHtml.includes('data-type="mathBlock"') || bodyHtml.includes('data-type="mathInline"');
  if (hasMath) {
    const { getInlineKatexCss, renderMathToHtml } = await import('@/services/mathRender');
    extraMathCss = await getInlineKatexCss();
    const blockMatches = Array.from(
      bodyHtml.matchAll(
        /<div data-type="mathBlock" data-latex="([^"]*)" class="ap-math-block"><code>[\s\S]*?<\/code><\/div>/g,
      ),
    );
    for (const m of blockMatches) {
      const latex = decodeBasicHtmlEntities(m[1] || '');
      const res = await renderMathToHtml(latex, true);
      const replacement = `<div class="ap-math-block">${res.html}</div>`;
      bodyHtml = bodyHtml.replace(m[0], () => replacement);
    }
    const inlineMatches = Array.from(
      bodyHtml.matchAll(
        /<span data-type="mathInline" data-latex="([^"]*)" class="ap-math-inline"><code>[\s\S]*?<\/code><\/span>/g,
      ),
    );
    for (const m of inlineMatches) {
      const latex = decodeBasicHtmlEntities(m[1] || '');
      const res = await renderMathToHtml(latex, false);
      const replacement = `<span class="ap-math-inline">${res.html}</span>`;
      bodyHtml = bodyHtml.replace(m[0], () => replacement);
    }
  }

  return { bodyHtml, extraMathCss };
}

/**
 * 异步构建全功能高保真导出 HTML：
 * - 支持全部 11 套古典诗境色板与出版级标题/引用/三线表结构；
 * - 按需预加载冷门语种并接入 lowlight 代码语法着色，预渲染 Mermaid 与 KaTeX 离线字体；
 * - 富文本复制模式自动实化伪元素并内联核心样式，高保真粘贴至公众号后台与外部办公软件。
 */
export async function buildEnhancedDocHtml(options: EnhancedExportOptions): Promise<string> {
  const { title, markdown, imageDataMap = {}, mode, lang, uiSkin, uiAccent, layout = 'desktop' } =
    options;
  const resolved = resolveExportSkinAndPolarity(uiSkin, options.theme);
  const effectiveTheme: 'light' | 'dark' =
    mode === 'pdf' && !uiSkin ? 'light' : resolved.polarity;

  const { bodyHtml, extraMathCss } = await renderEnhancedExportParts({
    markdown,
    imageDataMap,
    theme: effectiveTheme,
    uiSkin: resolved.skin,
    lang,
    wrapCodeLines: mode !== 'clipboard-rich',
  });

  if (mode === 'clipboard-rich') {
    return buildClipboardRichHtml(bodyHtml, extraMathCss, resolved.skin, effectiveTheme, uiAccent);
  }

  const safeTitle = escapeHtml(title || 'Document');
  const isPdf = mode === 'pdf';
  return `<!DOCTYPE html>
<html lang="${lang === 'en' ? 'en' : 'zh-CN'}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${safeTitle}</title>
<style>
${buildExportStyles(effectiveTheme, isPdf, uiAccent, uiSkin, layout)}
${extraMathCss}
</style>
</head>
<body>
  <main class="doc-root">${bodyHtml}</main>
</body>
</html>`;
}

/**
 * 将含 foreignObject 的 SVG 编码为内联 Base64 Data URL。
 * 规避 macOS WKWebView 对 blob: URL SVG 绘制到 Canvas 时触发跨源污染（SecurityError: The operation is insecure.）。
 */
export function encodeSvgMarkupToDataUrl(svgMarkup: string): string {
  const bytes = new TextEncoder().encode(svgMarkup);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return `data:image/svg+xml;base64,${btoa(binary)}`;
}

/**
 * 将离屏测量容器内超宽的块级数学公式按可用内容宽度等比缩小，避免静态长图出现横向滚动条或右侧裁切。
 */
function fitOversizedMathBlocks(root: ParentNode): void {
  const mathBlocks = Array.from(root.querySelectorAll('.ap-math-block')) as HTMLElement[];
  for (const blockEl of mathBlocks) {
    const cs = getComputedStyle(blockEl);
    const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    const availW = blockEl.clientWidth - padX;
    const displayEl = blockEl.querySelector('.katex-display') as HTMLElement | null;
    if (!displayEl || availW <= 0) continue;

    const contentW = Math.ceil(displayEl.scrollWidth);
    if (contentW <= availW + 1) continue;

    const rawH = Math.ceil(displayEl.getBoundingClientRect().height || displayEl.scrollHeight);
    const ratio = Math.max(0.35, Number((availW / contentW).toFixed(4)));
    const scaledW = Math.ceil(contentW * ratio);
    const scaledH = Math.ceil(rawH * ratio);

    blockEl.style.overflow = 'hidden';
    blockEl.style.textAlign = 'left';
    displayEl.style.display = 'inline-block';
    displayEl.style.margin = '0';
    displayEl.style.width = `${contentW}px`;
    displayEl.style.transformOrigin = 'left top';
    displayEl.style.transform = `scale(${ratio})`;
    displayEl.style.marginRight = `-${Math.max(0, contentW - scaledW)}px`;
    displayEl.style.marginBottom = `-${Math.max(0, rawH - scaledH)}px`;
  }
}

/**
 * 通过 Shadow DOM 隔离测量 + 原生 SVG foreignObject + 离屏 Canvas 渲染高清 PNG 长图字节流（严禁污染主窗口全局样式）。
 * 支持全部 11 套古典诗境，以及桌面宽版（820px · 2×）与手机竖版（480px · 3×）双画幅输出。
 */
export async function renderDocToLongPngBytes(options: {
  title: string;
  markdown: string;
  imageDataMap?: Record<string, string>;
  theme: 'light' | 'dark';
  uiSkin?: PoeticSkinId;
  uiAccent?: AccentColor;
  layout?: ExportPngLayout;
  lang?: 'zh' | 'en';
}): Promise<Uint8Array> {
  const { markdown, imageDataMap = {}, theme, uiSkin, uiAccent, layout = 'desktop', lang } = options;
  const resolved = resolveExportSkinAndPolarity(uiSkin, theme);
  const v = resolveExportVisualTokens(resolved.skin, resolved.polarity, uiAccent);

  const { bodyHtml, extraMathCss } = await renderEnhancedExportParts({
    markdown,
    imageDataMap,
    theme: resolved.polarity,
    uiSkin: resolved.skin,
    lang,
  });

  const isMobile = layout === 'mobile';
  const cardWidth = isMobile ? 480 : 820;
  const outerPad = isMobile ? 16 : 24;
  const totalWidth = cardWidth + outerPad * 2;
  const styles = `${buildExportStyles(resolved.polarity, false, uiAccent, resolved.skin, layout)}\n${extraMathCss}`;
  const outerBg = v.canvasBg;

  // 若含内联 KaTeX 数学字体，临时在主文档 head 挂载 @font-face 触发 WKWebView 字体加载（finally 必移除防污染）
  let tempFontStyleEl: HTMLStyleElement | null = null;
  if (extraMathCss) {
    const fontFaceRules = extraMathCss.match(/@font-face\{[^}]*\}/g);
    if (fontFaceRules && fontFaceRules.length > 0) {
      tempFontStyleEl = document.createElement('style');
      tempFontStyleEl.setAttribute('data-anchor-export-fonts', '1');
      tempFontStyleEl.textContent = fontFaceRules.join('\n');
      document.head.appendChild(tempFontStyleEl);
    }
  }

  // 使用 Shadow DOM 物理隔离离屏测量样式，彻底杜绝全局样式泄漏与主窗口闪屏，并在 finally 必删节点
  const probe = document.createElement('div');
  probe.style.cssText = `position:fixed;left:-10000px;top:0;width:${totalWidth}px;pointer-events:none;z-index:-1;`;
  const shadow = probe.attachShadow({ mode: 'open' });
  shadow.innerHTML = `<style>${styles}</style><div class="export-stage" style="width:${totalWidth}px;padding:${outerPad}px;background:${outerBg};"><div class="doc-root" style="margin:0;">${bodyHtml}</div></div>`;
  document.body.appendChild(probe);

  let measuredHeight = 260;
  let serializedStage = '';
  try {
    // 等待主文档中临时注册的内联数学字体就绪（附 2.5s 超时保护），确保 WKWebView 测高与公式字形精准
    if (tempFontStyleEl && document.fonts?.ready) {
      await Promise.race([
        document.fonts.ready,
        new Promise<void>((resolve) => {
          setTimeout(resolve, 2500);
        }),
      ]);
    }
    // 对非 data: 外部图片在绘图前降级为清晰占位，防止 SVG foreignObject 污染 Canvas 触发 SecurityError
    const imgs = Array.from(shadow.querySelectorAll('img'));
    for (const imgEl of imgs) {
      const srcVal = imgEl.getAttribute('src') || '';
      if (!srcVal.startsWith('data:image/')) {
        const placeholder = document.createElement('div');
        placeholder.style.cssText =
          'padding:14px 16px;margin:10px 0;border-radius:8px;border:1px dashed currentColor;opacity:0.65;font-size:12px;text-align:center;';
        placeholder.textContent = imgEl.getAttribute('alt') || srcVal || '[External Image]';
        imgEl.replaceWith(placeholder);
      }
    }

    // 等待内联图片解码完成（单张 3 秒超时保护，避免异常图片阻塞导出）
    const inlineImgs = Array.from(shadow.querySelectorAll('img'));
    await Promise.all(
      inlineImgs.map(
        (img) =>
          new Promise<void>((resolve) => {
            if (img.complete) {
              resolve();
              return;
            }
            const timer = setTimeout(resolve, 3000);
            const done = () => {
              clearTimeout(timer);
              resolve();
            };
            img.onload = done;
            img.onerror = done;
          }),
      ),
    );

    fitOversizedMathBlocks(shadow);

    const stageEl = shadow.querySelector('.export-stage') as HTMLElement;
    const stageBoxHeight = Math.max(stageEl.scrollHeight, stageEl.getBoundingClientRect().height);
    // 取消 14000px 硬截断上限，并预留 2px 亚像素余量防止卡片底边框或末行被裁切
    measuredHeight = Math.max(260, Math.ceil(stageBoxHeight) + 2);
    // 使用 XMLSerializer 保证 foreignObject 内严格符合 XHTML 语法
    serializedStage = new XMLSerializer().serializeToString(stageEl);
  } finally {
    probe.remove();
    tempFontStyleEl?.remove();
  }

  // 使用 CDATA 包裹 CSS，彻底避免 `&` / `>` 导致 SVG XML 解析失败
  const safeCssForXml = styles.replace(/\]\]>/g, ']]&gt;');
  const svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="${measuredHeight}">
    <foreignObject width="100%" height="100%">
      <div xmlns="http://www.w3.org/1999/xhtml" style="width:${totalWidth}px;min-height:${measuredHeight}px;background:${outerBg};">
        <style><![CDATA[${safeCssForXml}]]></style>
        ${serializedStage}
      </div>
    </foreignObject>
  </svg>`;

  const svgUrl = encodeSvgMarkupToDataUrl(svgMarkup);
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('渲染长图画布失败'));
    el.src = svgUrl;
  });

  // 桌面宽版默认 2×，手机分享竖版默认 3×（约 1440px 宽）；超长文档平滑降倍率以保内容完整且不突破画布高度上限
  let scale = isMobile ? 3 : 2;
  const maxCanvasHeight = 15000;
  if (measuredHeight * scale > maxCanvasHeight) {
    scale = Math.max(0.25, Number((maxCanvasHeight / measuredHeight).toFixed(4)));
  }
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(totalWidth * scale);
  canvas.height = Math.round(measuredHeight * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法初始化离屏画布上下文');
  ctx.fillStyle = outerBg;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);
  ctx.drawImage(img, 0, 0, totalWidth, measuredHeight);

  const pngBlob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('编码 PNG 长图失败'));
    }, 'image/png');
  });
  const buf = await pngBlob.arrayBuffer();
  return new Uint8Array(buf);
}
