import { isAccentColor, type AccentColor } from './types';
import { markdownToHtml } from './markdown';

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
    light: '#9A7330',
    dark: '#D2AA6B',
    inkLight: '#FFFFFF',
    inkDark: '#1B1406',
    softLight: 'rgba(154, 115, 48, 0.13)',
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

/** 构建导出共享的高保真双主题排版样式表（遵循 D7：HTML/PNG 同步海图白/午夜海图 + 内凹代码卡，PDF 保持白纸深字打印规范） */
function buildExportStyles(
  theme: 'light' | 'dark',
  isPrintPdf: boolean,
  uiAccent?: AccentColor,
): string {
  const isDark = theme === 'dark' && !isPrintPdf;
  const accentMeta = EXPORT_ACCENT_MAP[resolveActiveExportAccent(uiAccent)];
  let bg = '#E9F0F1';
  let paperBg = '#FFFFFF';
  if (isPrintPdf) {
    bg = '#FFFFFF';
    paperBg = '#FFFFFF';
  } else if (isDark) {
    bg = '#151E26';
    paperBg = '#1F2A35';
  }
  const subtleBg = isDark ? 'rgba(182,218,240,0.07)' : 'rgba(15,35,43,0.045)';
  const text1 = isDark ? '#EDF3F7' : '#0F232B';
  const text2 = isDark ? '#ABBBC8' : '#4A616A';
  const text3 = isDark ? '#8094A4' : '#81969E';
  const border = isDark ? '#314252' : '#D3DEE0';
  const accent = isDark ? accentMeta.dark : accentMeta.light;
  const accentInk = isDark ? accentMeta.inkDark : accentMeta.inkLight;
  const accentSoft = isDark ? accentMeta.softDark : accentMeta.softLight;

  // 代码块跟随浅/深主题纸面：浅色与 A4 打印采用海图浅雾底，深色采用内凹午夜代码卡
  const useLightCode = isPrintPdf || !isDark;
  const codeBg = useLightCode ? '#F3F7F8' : '#10171E';
  const codeBorder = useLightCode ? '#D3DEE0' : '#2B3A48';
  const codeFg = useLightCode ? '#132B35' : '#E9F0F5';
  const codeKeyword = useLightCode ? '#9A7330' : '#E0B972';
  const codeString = useLightCode ? '#1B8754' : '#8AD1AA';
  const codeNumber = useLightCode ? '#A66D19' : '#E0B972';
  const codeFunction = useLightCode ? '#236E94' : '#88C2DE';
  const codeType = useLightCode ? '#2B7FA8' : '#88C2DE';
  const codeVar = useLightCode ? '#C83E3B' : '#EC7872';
  const codeComment = useLightCode ? '#768B94' : '#728898';

  return `
  ${isPrintPdf ? '@page { size: A4 portrait; margin: 16mm 15mm; }' : ''}
  * {
    box-sizing: border-box;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  html, body {
    margin: 0;
    padding: 0;
    background: ${bg};
    color: ${text1};
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB",
      "SF Pro Text", "Microsoft YaHei UI", "Segoe UI Variable", sans-serif;
    font-size: ${isPrintPdf ? '13.5px' : '15.5px'};
    line-height: 1.82;
    -webkit-font-smoothing: antialiased;
    word-wrap: break-word;
    overflow-wrap: break-word;
  }
  .doc-root {
    width: 100%;
    max-width: ${isPrintPdf ? '100%' : '820px'};
    margin: ${isPrintPdf ? '0 auto' : '24px auto'};
    padding: ${isPrintPdf ? '0' : '42px 44px 56px'};
    background: ${paperBg};
    ${isPrintPdf ? '' : `border-radius: 16px; border: 1px solid ${border};`}
  }
  h1, h2, h3, h4, h5, h6 {
    color: ${text1};
    line-height: 1.32;
    break-after: avoid;
    page-break-after: avoid;
  }
  h1 {
    font-size: ${isPrintPdf ? '22px' : '30px'};
    font-weight: 700;
    margin: 0 0 16px;
    padding-bottom: 10px;
    border-bottom: 1px solid ${border};
  }
  h2 { font-size: ${isPrintPdf ? '17px' : '21px'}; font-weight: 650; margin: 26px 0 10px; padding-bottom: 6px; border-bottom: 1px solid ${border}; }
  h3 { font-size: ${isPrintPdf ? '14.5px' : '17px'}; font-weight: 600; margin: 18px 0 8px; }
  h4 { font-size: 14.5px; font-weight: 600; margin: 14px 0 6px; }
  h5 { font-size: 13px; font-weight: 600; margin: 12px 0 4px; color: ${text2}; }
  h6 { font-size: 12px; font-weight: 600; margin: 10px 0 4px; color: ${text3}; }
  p { margin: 0 0 11px; }
  p:empty::before { content: "\\200B"; }
  a { color: ${accent}; text-decoration: underline; word-break: break-all; }
  strong { font-weight: 650; color: ${text1}; }
  mark { background: ${isDark ? 'rgba(214,165,90,0.28)' : 'rgba(183,121,31,0.18)'}; color: ${text1}; padding: 0 3px; border-radius: 3px; }
  kbd { display: inline-block; padding: 1px 6px; font-family: "DIN Alternate", "Bahnschrift", ui-monospace, monospace; font-size: 0.84em; border: 1px solid ${border}; border-radius: 4px; background: ${subtleBg}; color: ${text2}; }
  code { font-family: "SF Mono", Menlo, Monaco, Consolas, "Courier New", monospace; font-size: 0.88em; background: ${accentSoft}; color: ${accent}; padding: 1px 5px; border-radius: 4px; }
  pre {
    background: ${codeBg};
    border: 1px solid ${codeBorder};
    border-radius: 10px;
    padding: 13px 16px;
    margin: 14px 0;
    white-space: pre-wrap;
    word-break: break-word;
    overflow-wrap: anywhere;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  pre code { background: transparent; padding: 0; color: ${codeFg}; font-size: 12.5px; line-height: 1.65; }
  .hljs-comment, .hljs-quote, .hljs-meta { color: ${codeComment}; font-style: italic; }
  .hljs-keyword, .hljs-selector-tag, .hljs-subst { color: ${codeKeyword}; font-weight: 500; }
  .hljs-string, .hljs-regexp { color: ${codeString}; }
  .hljs-number, .hljs-literal, .hljs-attr { color: ${codeNumber}; }
  .hljs-title, .hljs-section, .hljs-name { color: ${codeFunction}; }
  .hljs-type, .hljs-built_in, .hljs-class { color: ${codeType}; }
  .hljs-variable, .hljs-tag, .hljs-attribute { color: ${codeVar}; }
  blockquote {
    margin: 12px 0;
    padding: 8px 14px;
    border-left: 3px solid ${accent};
    background: ${subtleBg};
    color: ${text2};
    border-radius: 0 8px 8px 0;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  blockquote p:last-child { margin-bottom: 0; }
  .ap-callout { margin: 12px 0; padding: 10px 14px; border-radius: 8px; border: 1px solid ${border}; border-left-width: 3px; break-inside: avoid; page-break-inside: avoid; }
  .ap-callout-header { display: flex; align-items: center; gap: 6px; font-size: 12.5px; font-weight: 650; margin-bottom: 4px; }
  .ap-callout-icon { flex-shrink: 0; }
  .ap-callout-note { background: ${isDark ? 'rgba(110,184,218,0.11)' : 'rgba(43,127,168,0.09)'}; border-left-color: ${isDark ? '#6EB8DA' : '#2B7FA8'}; }
  .ap-callout-note .ap-callout-header { color: ${isDark ? '#6EB8DA' : '#2B7FA8'}; }
  .ap-callout-tip { background: ${isDark ? 'rgba(80,204,145,0.11)' : 'rgba(31,157,99,0.09)'}; border-left-color: ${isDark ? '#50CC91' : '#1F9D63'}; }
  .ap-callout-tip .ap-callout-header { color: ${isDark ? '#50CC91' : '#1F9D63'}; }
  .ap-callout-important { background: ${isDark ? 'rgba(210,170,107,0.11)' : 'rgba(154,115,48,0.09)'}; border-left-color: ${isDark ? '#D2AA6B' : '#9A7330'}; }
  .ap-callout-important .ap-callout-header { color: ${isDark ? '#D2AA6B' : '#9A7330'}; }
  .ap-callout-warning { background: ${isDark ? 'rgba(224,174,96,0.11)' : 'rgba(183,121,31,0.09)'}; border-left-color: ${isDark ? '#E0AE60' : '#B7791F'}; }
  .ap-callout-warning .ap-callout-header { color: ${isDark ? '#E0AE60' : '#B7791F'}; }
  .ap-callout-caution { background: ${isDark ? 'rgba(236,120,114,0.11)' : 'rgba(212,63,60,0.09)'}; border-left-color: ${isDark ? '#EC7872' : '#D43F3C'}; }
  .ap-callout-caution .ap-callout-header { color: ${isDark ? '#EC7872' : '#D43F3C'}; }
  .ap-frontmatter-card { margin: 0 0 16px; padding: 8px 12px; border-radius: 9px; background: ${subtleBg}; border: 1px solid ${border}; }
  .ap-fm-list { display: flex; flex-wrap: wrap; gap: 6px 10px; }
  .ap-fm-pill { display: inline-flex; gap: 5px; padding: 2px 8px; border-radius: 4px; background: ${paperBg}; border: 1px solid ${border}; font-size: 12px; }
  .ap-fm-key { color: ${text3}; font-weight: 600; }
  .ap-details-block { margin: 12px 0; padding: 8px 12px; border-radius: 8px; border: 1px solid ${border}; background: ${subtleBg}; }
  .ap-details-block > summary { font-weight: 600; cursor: pointer; }
  .ap-math-block { margin: 14px 0; padding: 12px; border-radius: 8px; background: ${subtleBg}; text-align: center; overflow-x: auto; }
  .ap-mermaid-export { margin: 14px 0; padding: 14px; border-radius: 10px; border: 1px solid ${border}; background: ${paperBg}; text-align: center; break-inside: avoid; page-break-inside: avoid; }
  .ap-mermaid-export svg { max-width: 100%; height: auto; }
  .ap-inline-toc { margin: 12px 0; padding: 10px 14px; border-radius: 8px; background: ${subtleBg}; border: 1px solid ${border}; }
  .ap-inline-toc-title { font-size: 12px; font-weight: 600; color: ${text2}; margin-bottom: 6px; }
  .ap-inline-toc ul { list-style: none; padding-left: 0; margin: 4px 0 0; }
  .ap-inline-toc-item { margin: 2px 0; font-size: 13px; }
  .ap-inline-toc-l2 { padding-left: 12px; }
  .ap-inline-toc-l3 { padding-left: 24px; }
  .ap-inline-toc-l4 { padding-left: 36px; }
  .ap-inline-toc-l5 { padding-left: 48px; }
  .ap-inline-toc-l6 { padding-left: 60px; }
  .ap-footnotes { margin-top: 24px; font-size: 12.5px; color: ${text2}; }
  hr { border: 0; border-top: 1px solid ${border}; margin: 18px 0; }
  ul, ol { margin: 6px 0 12px; padding-left: 22px; }
  li { margin: 4px 0; }
  li p { margin: 0; }
  ul[data-type="taskList"] { list-style: none; padding-left: 0; }
  ul[data-type="taskList"] li { display: flex; align-items: flex-start; gap: 8px; margin: 5px 0; }
  ul[data-type="taskList"] li > label { display: inline-flex; align-items: center; margin-top: 3px; flex-shrink: 0; }
  ul[data-type="taskList"] li > div { flex: 1; min-width: 0; }
  ul[data-type="taskList"] li[data-checked="true"] > div { color: ${text3}; text-decoration: line-through; }
  .pdf-cb { display: inline-flex; align-items: center; justify-content: center; width: 14px; height: 14px; border-radius: 3.5px; border: 1.5px solid ${text3}; background: ${paperBg}; color: ${accentInk}; font-size: 10px; font-weight: 700; line-height: 1; }
  .pdf-cb-checked { background: ${accent}; border-color: ${accent}; }
  table { width: 100%; border-collapse: collapse; margin: 14px 0; font-size: 13px; border: 0.5px solid ${border}; }
  thead { display: table-header-group; }
  tr { break-inside: avoid; page-break-inside: avoid; }
  th, td { border: 0.5px solid ${border}; padding: 7px 11px; text-align: left; vertical-align: top; }
  th { background: ${subtleBg}; font-size: 12.5px; font-weight: 600; color: ${text2}; }
  tbody tr:nth-child(even) td { background: ${isDark ? 'rgba(255,255,255,0.02)' : 'rgba(15,35,43,0.02)'}; }
  img { display: block; max-width: 100%; ${isPrintPdf ? 'max-height: 220mm;' : ''} height: auto; object-fit: contain; margin: 10px 0; border-radius: 6px; border: 1px solid ${border}; break-inside: avoid; page-break-inside: avoid; }
  img[data-align="center"] { margin-left: auto; margin-right: auto; }
  img[data-align="right"] { margin-left: auto; margin-right: 0; }
  .ap-img-figure { margin: 12px 0; padding: 0; break-inside: avoid; page-break-inside: avoid; }
  .ap-img-figure img { margin-bottom: 4px; }
  .ap-img-figure figcaption { font-size: 12px; color: ${text3}; text-align: center; line-height: 1.5; }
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
  lang?: 'zh' | 'en';
  mode: 'pdf' | 'html' | 'clipboard-rich';
}

/** 为「复制带格式富文本」写入关键元素内联样式，确保粘贴至 Word / 邮件 / 飞书 / 公众号不丢排版 */
function buildClipboardRichHtml(bodyHtml: string, extraMathCss: string): string {
  if (typeof document === 'undefined') {
    return bodyHtml;
  }
  const tpl = document.createElement('template');
  tpl.innerHTML = bodyHtml;
  const root = tpl.content;

  const appendStyle = (el: Element, cssText: string) => {
    const prev = el.getAttribute('style');
    el.setAttribute('style', prev ? `${prev};${cssText}` : cssText);
  };

  root.querySelectorAll('pre').forEach((el) => {
    appendStyle(
      el,
      'background:#f6f8fc;border:1px solid #e5e5ea;border-radius:8px;padding:12px 14px;margin:12px 0;font-family:Menlo,Consolas,monospace;font-size:12.5px;line-height:1.6;white-space:pre-wrap',
    );
  });
  root.querySelectorAll('code').forEach((el) => {
    if (!el.closest('pre')) {
      appendStyle(
        el,
        'background:#f3f5fa;color:#0066cc;padding:1px 5px;border-radius:4px;font-family:Menlo,Consolas,monospace;font-size:0.88em',
      );
    }
  });
  root.querySelectorAll('blockquote').forEach((el) => {
    appendStyle(
      el,
      'margin:12px 0;padding:8px 14px;border-left:3px solid #0066cc;background:#f6f8fc;color:#4e5668;border-radius:0 6px 6px 0',
    );
  });
  root.querySelectorAll('table').forEach((el) => {
    appendStyle(el, 'width:100%;border-collapse:collapse;margin:12px 0;font-size:13px;border:1px solid #e5e5ea');
  });
  root.querySelectorAll('th').forEach((el) => {
    appendStyle(el, 'border:1px solid #e5e5ea;padding:6px 10px;background:#f6f8fc;font-weight:600');
  });
  root.querySelectorAll('td').forEach((el) => {
    appendStyle(el, 'border:1px solid #e5e5ea;padding:6px 10px;vertical-align:top');
  });
  root.querySelectorAll('mark').forEach((el) => {
    appendStyle(el, 'background:#fff3b0;color:#1d1d1f;padding:0 3px;border-radius:3px');
  });
  root.querySelectorAll('kbd').forEach((el) => {
    appendStyle(
      el,
      'display:inline-block;padding:1px 5px;font-size:12px;font-family:Menlo,Consolas,monospace;color:#1d1d1f;background:#f3f5fa;border:1px solid #d1d5db;border-bottom-width:2px;border-radius:4px',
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
        'display:inline-block;width:14px;height:14px;line-height:13px;text-align:center;border-radius:3px;border:1px solid #0066cc;background:#0066cc;color:#ffffff;font-size:10px;font-weight:700;vertical-align:middle;margin-right:4px',
      );
    } else {
      // 未勾选框同时保留方框边框与清晰符号占位，防止外部编辑器剥离空 span 边框后彻底消失
      if (!el.textContent?.trim()) {
        el.textContent = '☐';
      }
      appendStyle(
        el,
        'display:inline-block;width:14px;height:14px;line-height:13px;text-align:center;color:#64748b;font-size:13px;vertical-align:middle;margin-right:4px',
      );
    }
  });
  root.querySelectorAll('.ap-frontmatter-card').forEach((el) => {
    appendStyle(
      el,
      'margin:0 0 14px;padding:10px 14px;border-radius:8px;background:#f6f8fc;border:1px solid #e5e5ea;font-size:12.5px',
    );
  });
  root.querySelectorAll('.ap-fm-row').forEach((el) => {
    appendStyle(el, 'display:flex;gap:8px;padding:2px 0;align-items:baseline');
  });
  root.querySelectorAll('.ap-fm-key').forEach((el) => {
    appendStyle(el, 'min-width:72px;color:#7d8596;font-weight:600');
  });
  root.querySelectorAll('.ap-fm-pill').forEach((el) => {
    appendStyle(
      el,
      'display:inline-block;padding:1px 7px;margin:0 4px 2px 0;border-radius:999px;background:#e8f0fe;color:#0066cc;font-size:11.5px',
    );
  });
  root.querySelectorAll('.ap-details-block').forEach((el) => {
    appendStyle(
      el,
      'margin:12px 0;padding:10px 14px;border-radius:8px;border:1px solid #e5e5ea;background:#fafbfe',
    );
  });
  root.querySelectorAll('.ap-details-block > summary').forEach((el) => {
    appendStyle(el, 'font-weight:600;color:#1d1d1f;margin-bottom:6px');
  });
  root.querySelectorAll('.ap-inline-toc').forEach((el) => {
    appendStyle(
      el,
      'margin:12px 0;padding:10px 14px;border-radius:8px;border:1px solid #e5e5ea;background:#f6f8fc;font-size:13px',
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
      appendStyle(caption, `font-size:12px;color:#7d8596;text-align:${textAlign};margin-top:4px`);
    }
  });

  const calloutPalettes: Record<string, { bg: string; bar: string; title: string }> = {
    'ap-callout-note': { bg: '#f0f9ff', bar: '#0ea5e9', title: '#0ea5e9' },
    'ap-callout-tip': { bg: '#f0fdf4', bar: '#22c55e', title: '#16a34a' },
    'ap-callout-important': { bg: '#f5f3ff', bar: '#7c5cf0', title: '#7c5cf0' },
    'ap-callout-warning': { bg: '#fffbeb', bar: '#f59e0b', title: '#d97706' },
    'ap-callout-caution': { bg: '#fef2f2', bar: '#ef4444', title: '#dc2626' },
  };
  root.querySelectorAll('.ap-callout').forEach((el) => {
    let palette = calloutPalettes['ap-callout-note'];
    for (const [cls, pal] of Object.entries(calloutPalettes)) {
      if (el.classList.contains(cls)) {
        palette = pal;
        break;
      }
    }
    appendStyle(
      el,
      `margin:12px 0;padding:10px 14px;border-radius:8px;background:${palette.bg};border:1px solid #e5e5ea;border-left:3.5px solid ${palette.bar}`,
    );
    const header = el.querySelector('.ap-callout-header');
    if (header) {
      appendStyle(header, `font-size:12.5px;font-weight:700;color:${palette.title};margin-bottom:4px`);
    }
  });

  const hljsColors: Record<string, string> = {
    'hljs-comment': 'color:#7A869A;font-style:italic',
    'hljs-quote': 'color:#7A869A;font-style:italic',
    'hljs-keyword': 'color:#AF00DB;font-weight:500',
    'hljs-string': 'color:#0F7B45',
    'hljs-number': 'color:#C25E00',
    'hljs-literal': 'color:#C25E00',
    'hljs-title': 'color:#005CC5',
    'hljs-type': 'color:#0D7A7A',
    'hljs-built_in': 'color:#0D7A7A',
    'hljs-variable': 'color:#B31D28',
    'hljs-attr': 'color:#C25E00',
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
  return `${styleBlock}<div style="font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Segoe UI',sans-serif;color:#1d1d1f;line-height:1.72;font-size:14.5px;">${wrap.innerHTML}</div>`;
}

/** 内部共享：按需预加载冷门语言、预渲染 Mermaid 与 KaTeX，产出干净的正文 HTML 与内联公式 CSS */
async function renderEnhancedExportParts(options: {
  markdown: string;
  imageDataMap: Record<string, string>;
  theme: 'light' | 'dark';
  lang?: 'zh' | 'en';
}): Promise<{ bodyHtml: string; extraMathCss: string }> {
  const { markdown, imageDataMap, theme, lang } = options;
  const { ensureDocumentCodeLanguages, highlightCodeToHtml } = await import(
    '@/services/codeHighlight'
  );
  await ensureDocumentCodeLanguages(markdown);

  let bodyHtml = markdownToHtml(markdown || '', {
    addHeadingIds: true,
    renderImageCaptions: true,
    lang,
    resolveImageSrc: (src) => imageDataMap[src] || src,
    highlightCode: highlightCodeToHtml,
  });
  bodyHtml = applyStaticTableAlignments(renderStaticCheckboxes(bodyHtml));

  // 按需预渲染 Mermaid 矢量图（忽略大小写，兼容 ```Mermaid / ```MERMAID，回调替换防 `$` 误展开）
  if (/language-mermaid/i.test(bodyHtml)) {
    const { renderMermaidToSvg } = await import('@/services/mermaidRender');
    const matches = Array.from(
      bodyHtml.matchAll(/<pre><code class="language-mermaid">([\s\S]*?)<\/code><\/pre>/gi),
    );
    for (const m of matches) {
      const src = decodeBasicHtmlEntities(m[1] || '');
      const rendered = await renderMermaidToSvg(src, theme);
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
 * - 按需预加载冷门语种并接入 lowlight 代码语法着色；
 * - 若文档含数学公式或 Mermaid 图表，异步预渲染为离线矢量 HTML / SVG 并按需内联 KaTeX woff2 字体；
 * - 富文本复制模式自动内联核心视觉样式以高保真粘贴至外部办公应用。
 */
export async function buildEnhancedDocHtml(options: EnhancedExportOptions): Promise<string> {
  const { title, markdown, imageDataMap = {}, mode, lang } = options;
  const theme: 'light' | 'dark' = mode === 'pdf' ? 'light' : (options.theme ?? 'light');
  const { bodyHtml, extraMathCss } = await renderEnhancedExportParts({
    markdown,
    imageDataMap,
    theme,
    lang,
  });

  if (mode === 'clipboard-rich') {
    return buildClipboardRichHtml(bodyHtml, extraMathCss);
  }

  const safeTitle = escapeHtml(title || 'Document');
  const isPdf = mode === 'pdf';
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${safeTitle}</title>
<style>
${buildExportStyles(theme, isPdf)}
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
 * 通过 Shadow DOM 隔离测量 + 原生 SVG foreignObject + 离屏 Canvas 渲染高清 PNG 长图字节流（严禁污染主窗口全局样式）。
 */
export async function renderDocToLongPngBytes(options: {
  title: string;
  markdown: string;
  imageDataMap?: Record<string, string>;
  theme: 'light' | 'dark';
  lang?: 'zh' | 'en';
}): Promise<Uint8Array> {
  const { markdown, imageDataMap = {}, theme, lang } = options;
  const { bodyHtml, extraMathCss } = await renderEnhancedExportParts({
    markdown,
    imageDataMap,
    theme,
    lang,
  });
  const cardWidth = 820;
  const styles = `${buildExportStyles(theme, false)}\n${extraMathCss}`;
  const bg = theme === 'dark' ? '#1F2A35' : '#E9F0F1';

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
  probe.style.cssText = `position:fixed;left:-10000px;top:0;width:${cardWidth}px;pointer-events:none;z-index:-1;`;
  const shadow = probe.attachShadow({ mode: 'open' });
  shadow.innerHTML = `<style>${styles}</style><div class="doc-root" style="padding:36px 40px 44px;max-width:${cardWidth}px;background:${bg};">${bodyHtml}</div>`;
  document.body.appendChild(probe);

  let measuredHeight = 240;
  let serializedRoot = '';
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

    const rootEl = shadow.querySelector('.doc-root') as HTMLElement;
    measuredHeight = Math.min(14000, Math.max(240, Math.ceil(rootEl.scrollHeight)));
    // 使用 XMLSerializer 保证 foreignObject 内严格符合 XHTML 语法
    serializedRoot = new XMLSerializer().serializeToString(rootEl);
  } finally {
    probe.remove();
    tempFontStyleEl?.remove();
  }

  // 使用 CDATA 包裹 CSS，彻底避免 `&` / `>` 导致 SVG XML 解析失败
  const safeCssForXml = styles.replace(/\]\]>/g, ']]&gt;');
  const svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" width="${cardWidth}" height="${measuredHeight}">
    <foreignObject width="100%" height="100%">
      <div xmlns="http://www.w3.org/1999/xhtml" style="width:${cardWidth}px;min-height:${measuredHeight}px;background:${bg};">
        <style><![CDATA[${safeCssForXml}]]></style>
        ${serializedRoot}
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

  // 动态适配像素缩放倍率，确保 Canvas 像素高度不超过浏览器 15000px 安全上限防白屏
  let scale = 2;
  if (measuredHeight * scale > 15000) {
    scale = Math.max(1, Number((15000 / measuredHeight).toFixed(2)));
  }
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(cardWidth * scale);
  canvas.height = Math.round(measuredHeight * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法初始化离屏画布上下文');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);
  ctx.drawImage(img, 0, 0);

  const pngBlob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('编码 PNG 长图失败'));
    }, 'image/png');
  });
  const buf = await pngBlob.arrayBuffer();
  return new Uint8Array(buf);
}
