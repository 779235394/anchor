import { describe, expect, it } from 'vitest';
import { buildPrintableDocHtml, encodeSvgMarkupToDataUrl } from '../docExport';

describe('buildPrintableDocHtml', () => {
  it('renders self-contained light A4 HTML with resolved images, tables, code blocks, and static checkboxes', () => {
    const md = [
      '# 方案评审',
      '',
      '- [x] 已完成调研',
      '- [ ] 待确认细节',
      '',
      '| 模块 | 状态 |',
      '| --- | --- |',
      '| 知识库 | 完成 |',
      '',
      '![架构图](../attachments/arch.png)',
      '',
      '```ts',
      'const ok = true;',
      '```',
    ].join('\n');

    const html = buildPrintableDocHtml('方案 <评审> & "v1"', md, {
      '../attachments/arch.png': 'data:image/png;base64,AAAA',
    });

    expect(html).toContain('<title>方案 &lt;评审&gt; &amp; &quot;v1&quot;</title>');
    expect(html).toContain('size: A4 portrait');
    expect(html).toContain('src="data:image/png;base64,AAAA"');
    expect(html).toContain('<table>');
    expect(html).toContain('pdf-cb-checked');
    expect(html).toContain('<span class="pdf-cb" aria-hidden="true"></span>');
    expect(html).not.toContain('<input type="checkbox"');
    expect(html).toContain('const ok = true;');
  });
});

describe('encodeSvgMarkupToDataUrl', () => {
  it('encodes UTF-8 foreignObject SVG into a non-blob base64 data URL safe for WKWebView Canvas', () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="820" height="240"><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml"><h1>中文长图 &amp; 公式</h1></div></foreignObject></svg>';
    const dataUrl = encodeSvgMarkupToDataUrl(svg);

    expect(dataUrl.startsWith('data:image/svg+xml;base64,')).toBe(true);
    expect(dataUrl.startsWith('blob:')).toBe(false);
    const decoded = Buffer.from(dataUrl.slice('data:image/svg+xml;base64,'.length), 'base64').toString('utf8');
    expect(decoded).toBe(svg);
  });
});
