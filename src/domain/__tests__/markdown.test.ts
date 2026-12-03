import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  extractLocalFilePaths,
  looksLikeMarkdown,
  markdownToHtml,
  markdownToPlainText,
  tiptapJsonToMarkdown,
  tiptapSliceToPlainText,
  toggleMarkdownTaskItem,
} from '../markdown';

describe('domain/markdown', () => {
  it('renders Markdown emphasis, links, lists, and task lists safely', () => {
    const md = [
      '检查 **核心接口** 与 ==重点指标==，参考 `v0.4.0` 与 [GitHub](https://github.com/779235394/anchor)',
      '',
      '- [ ] 第一项任务',
      '- [x] 第二项已完成',
      '',
      '- 普通要点 <script>alert(1)</script>',
    ].join('\n');

    const html = markdownToHtml(md);
    expect(html).toContain('<strong>核心接口</strong>');
    expect(html).toContain('<mark>重点指标</mark>');
    expect(html).toContain('<code>v0.4.0</code>');
    expect(html).toContain('href="https://github.com/779235394/anchor"');
    expect(html).toContain('data-type="taskList"');
    expect(html).toContain('data-checked="false"');
    expect(html).toContain('data-checked="true"');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('blocks unsafe javascript: links', () => {
    const html = markdownToHtml('[click](javascript:alert(1))');
    expect(html).not.toContain('href="javascript:');
  });

  it('serializes TipTap JSON AST cleanly back into readable Markdown', () => {
    const doc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: '处理 ' },
            { type: 'text', text: 'P1 阻塞', marks: [{ type: 'bold' }] },
            { type: 'text', text: ' 并查看 ' },
            {
              type: 'text',
              text: '文档',
              marks: [{ type: 'link', attrs: { href: 'https://example.com/doc' } }],
            },
          ],
        },
        {
          type: 'taskList',
          content: [
            {
              type: 'taskItem',
              attrs: { checked: false },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: '核对埋点' }] }],
            },
            {
              type: 'taskItem',
              attrs: { checked: true },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: '发版验收' }] }],
            },
          ],
        },
      ],
    };

    expect(tiptapJsonToMarkdown(doc)).toBe(
      '处理 **P1 阻塞** 并查看 [文档](https://example.com/doc)\n\n- [ ] 核对埋点\n- [x] 发版验收',
    );
  });

  it('round-trips headings, ordered lists, strikethrough, and blockquotes', () => {
    const md = [
      '## 迭代要点',
      '',
      '1. 修复 ~~旧样式~~ 问题',
      '2. 补充常驻工具栏',
      '',
      '> 保持明文 Markdown 可读',
    ].join('\n');

    const html = markdownToHtml(md);
    expect(html).toContain('<h2>迭代要点</h2>');
    expect(html).toContain('<ol><li><p>修复 <s>旧样式</s> 问题</p></li><li><p>补充常驻工具栏</p></li></ol>');
    expect(html).toContain('<blockquote><p>保持明文 Markdown 可读</p></blockquote>');

    const serialized = tiptapJsonToMarkdown({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '迭代要点' }] },
        {
          type: 'orderedList',
          attrs: { start: 1 },
          content: [
            {
              type: 'listItem',
              content: [
                {
                  type: 'paragraph',
                  content: [
                    { type: 'text', text: '修复 ' },
                    { type: 'text', text: '旧样式', marks: [{ type: 'strike' }] },
                    { type: 'text', text: ' 问题' },
                  ],
                },
              ],
            },
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: '补充常驻工具栏' }] }],
            },
          ],
        },
        {
          type: 'blockquote',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: '保持明文 Markdown 可读' }] }],
        },
      ],
    });
    expect(serialized).toBe(md);
  });

  it('toggles individual task checkboxes in place', () => {
    const md = '背景说明\n\n- [ ] 第一步\n- [x] 第二步\n- [ ] 第三步';
    const toggled0 = toggleMarkdownTaskItem(md, 0);
    expect(toggled0).toBe('背景说明\n\n- [x] 第一步\n- [x] 第二步\n- [ ] 第三步');

    const toggled1 = toggleMarkdownTaskItem(toggled0, 1);
    expect(toggled1).toBe('背景说明\n\n- [x] 第一步\n- [ ] 第二步\n- [ ] 第三步');
  });

  it('extracts clean plain text from rich Markdown', () => {
    const plain = markdownToPlainText(
      '## 周会结论\n- [x] 跟进 **首页改版** [原型](https://figma.com/1)\n> 关注 `P99` 延迟',
    );
    expect(plain).toBe('周会结论\n跟进 首页改版 原型\n关注 P99 延迟');
  });

  it('detects pasted local file paths without false positives on prose or URLs', () => {
    expect(
      extractLocalFilePaths('/Users/heheyouming/Library/Containers/com.wiheads.paste/Data/a.png'),
    ).toEqual(['/Users/heheyouming/Library/Containers/com.wiheads.paste/Data/a.png']);

    expect(
      extractLocalFilePaths('file:///Users/test/Desktop/spec%20v1.pdf\n"C:\\Users\\a\\doc.docx"'),
    ).toEqual(['file:///Users/test/Desktop/spec%20v1.pdf', '"C:\\Users\\a\\doc.docx"']);

    expect(extractLocalFilePaths('https://github.com/779235394/anchor')).toEqual([]);
    expect(extractLocalFilePaths('修改所有业务模块的阅读时间上报')).toEqual([]);
    expect(extractLocalFilePaths('/api/v1/orders 接口超时')).toEqual([]);
  });

  it('round-trips GFM tables, images with relative mdSrc, and fenced code languages', () => {
    const md = [
      '```ts',
      'const x = 1;',
      '```',
      '',
      '| 模块 | 状态 |',
      '| --- | --- |',
      '| 知识库 | 开发中 |',
      '',
      '![架构图](../attachments/arch.png)',
    ].join('\n');

    const html = markdownToHtml(md, {
      resolveImageSrc: (src) => (src.includes('arch.png') ? 'data:image/png;base64,AAA' : src),
      addHeadingIds: true,
    });
    expect(html).toContain('<pre><code class="language-ts">const x = 1;</code></pre>');
    expect(html).toContain('<table><thead><tr><th><p>模块</p></th><th><p>状态</p></th></tr></thead>');
    expect(html).toContain('src="data:image/png;base64,AAA"');
    expect(html).toContain('data-md-src="../attachments/arch.png"');

    const serialized = tiptapJsonToMarkdown({
      type: 'doc',
      content: [
        { type: 'codeBlock', attrs: { language: 'ts' }, content: [{ type: 'text', text: 'const x = 1;' }] },
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: '模块' }] }] },
                { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: '状态' }] }] },
              ],
            },
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '知识库' }] }] },
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '开发中' }] }] },
              ],
            },
          ],
        },
        {
          type: 'image',
          attrs: { src: 'data:image/png;base64,AAA', mdSrc: '../attachments/arch.png', alt: '架构图' },
        },
      ],
    });
    expect(serialized).toBe(md);
  });

  it('parses single-dash GFM tables, escaped pipes, and detects Markdown for paste', () => {
    const md = [
      '| 名称 | 说明 |',
      '| :- | -: |',
      '| A \\| B | 正常展示 |',
    ].join('\n');

    expect(looksLikeMarkdown(md)).toBe(true);
    expect(looksLikeMarkdown('普通一句话文本')).toBe(false);

    const html = markdownToHtml(md);
    expect(html).toContain('<table><thead><tr><th><p>名称</p></th><th><p>说明</p></th></tr></thead>');
    expect(html).toContain('<td><p>A | B</p></td><td><p>正常展示</p></td>');
  });

  it('keeps empty trailing ordered and bullet list items inside the same list (including after trimEnd)', () => {
    // tiptapJsonToMarkdown trims trailing whitespace on the last line ("1. \n2. " -> "1. \n2.")
    const serialized = tiptapJsonToMarkdown({
      type: 'doc',
      content: [
        {
          type: 'orderedList',
          attrs: { start: 1 },
          content: [
            { type: 'listItem', content: [{ type: 'paragraph' }] },
            { type: 'listItem', content: [{ type: 'paragraph' }] },
          ],
        },
      ],
    });
    expect(serialized).toBe('1. \n2.');

    const olHtml = markdownToHtml(serialized);
    expect(olHtml).toBe('<ol><li><p></p></li><li><p></p></li></ol>');

    const ulHtml = markdownToHtml('- \n-');
    expect(ulHtml).toBe('<ul><li><p></p></li><li><p></p></li></ul>');

    // Does not falsely parse decimals or negative numbers as lists
    expect(markdownToHtml('3.14\n-1')).toBe('<p>3.14<br>-1</p>');
  });

  it('preserves ordered list start numbers and nested sublists between Edit and View', () => {
    const startHtml = markdownToHtml('3. 第三项\n4. 第四项');
    expect(startHtml).toBe('<ol start="3"><li><p>第三项</p></li><li><p>第四项</p></li></ol>');

    const nestedMd = [
      '1. 父级步骤',
      '  - 子要点 A',
      '  - 子要点 B',
      '2. 下一步',
    ].join('\n');
    expect(markdownToHtml(nestedMd)).toBe(
      '<ol><li><p>父级步骤</p><ul><li><p>子要点 A</p></li><li><p>子要点 B</p></li></ul></li><li><p>下一步</p></li></ol>',
    );
  });

  it('keeps View mode CSS and code blocks visually aligned with Edit mode (empty paragraphs, wrapping, trailing breaks)', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../../styles/global.css'), 'utf8');
    expect(css).toMatch(/\.ap-prose p:empty[^{]*::before\s*\{\s*content:\s*"\\200B";\s*\}/);
    expect(css).toMatch(/\.ap-prose pre\s*\{[^}]*white-space:\s*pre-wrap;/);

    const viewer = fs.readFileSync(
      path.resolve(__dirname, '../../components/DocMarkdownViewer.tsx'),
      'utf8',
    );
    expect(viewer).toContain('ap-code-trailing-break');
    expect(viewer).toContain("rawCode.endsWith('\\n')");
  });

  it('serializes TipTap selection slices to verbatim single-newline plain text without extra blank lines or NBSP', () => {
    // 1. Consecutive paragraphs join with a single '\n' (no ProseMirror '\n\n' inflation)
    expect(
      tiptapSliceToPlainText([
        { type: 'paragraph', content: [{ type: 'text', text: '账号：\u00a0admin' }] },
        { type: 'paragraph', content: [{ type: 'text', text: '密码：123456' }] },
        { type: 'paragraph', content: [{ type: 'text', text: '地址：https://example.com' }] },
      ]),
    ).toBe('账号： admin\n密码：123456\n地址：https://example.com');

    // 2. Explicit empty paragraph preserves exactly one blank line
    expect(
      tiptapSliceToPlainText([
        { type: 'paragraph', content: [{ type: 'text', text: '第一段' }] },
        { type: 'paragraph' },
        { type: 'paragraph', content: [{ type: 'text', text: '第二段' }] },
      ]),
    ).toBe('第一段\n\n第二段');

    // 3. Partial selection inside a single bullet item unwraps cleanly without prepending "- "
    expect(
      tiptapSliceToPlainText(
        [
          {
            type: 'bulletList',
            content: [
              {
                type: 'listItem',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: '核心接口' }] }],
              },
            ],
          },
        ],
        3,
      ),
    ).toBe('核心接口');

    // 4. Multi-item task list preserves markers with single newlines
    expect(
      tiptapSliceToPlainText([
        {
          type: 'taskList',
          content: [
            {
              type: 'taskItem',
              attrs: { checked: false },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: '待办 A' }] }],
            },
            {
              type: 'taskItem',
              attrs: { checked: true },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: '待办 B' }] }],
            },
          ],
        },
      ]),
    ).toBe('- [ ] 待办 A\n- [x] 待办 B');
  });
});
