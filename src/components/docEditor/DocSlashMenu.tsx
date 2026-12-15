import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Editor } from '@tiptap/react';
import {
  AlertOctagon,
  AlertTriangle,
  Bookmark,
  Calendar,
  CheckSquare,
  ChevronRightSquare,
  Clock,
  Code2,
  FileCode2,
  FileText,
  Flame,
  GitBranch,
  Heading1,
  Heading2,
  Heading3,
  ImagePlus,
  Info,
  Keyboard,
  Lightbulb,
  List,
  ListOrdered,
  ListTree,
  Minus,
  Network,
  Quote,
  Sigma,
  Sparkles,
  Table2,
  Workflow,
} from 'lucide-react';
import { todayStr } from '@/domain/date';
import {
  buildDocTemplate,
  renderDocTemplateVariables,
  stripMdExtension,
  type DocEntry,
  type DocTemplateKind,
} from '@/domain/docs';

/** 格式化当前本机日期与时分（YYYY-MM-DD HH:mm） */
function nowDateTimeStr(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export type SlashMenuCategory = 'common' | 'blocks' | 'media' | 'utility';

export const SLASH_MENU_CATEGORIES: ReadonlyArray<{
  id: SlashMenuCategory;
  labelZh: string;
  labelEn: string;
}> = [
  { id: 'common', labelZh: '常用', labelEn: 'Common' },
  { id: 'blocks', labelZh: '结构提示', labelEn: 'Blocks' },
  { id: 'media', labelZh: '图表公式', labelEn: 'Diagrams' },
  { id: 'utility', labelZh: '辅助', labelEn: 'Insert' },
];

export interface SlashMenuItem {
  id: string;
  labelZh: string;
  labelEn: string;
  /** 极简快捷按钮标签（用于首屏 6 格高频宫格） */
  shortLabelZh?: string;
  shortLabelEn?: string;
  /** 右侧原生 Markdown 语法速记角标 */
  shortcutHint?: string;
  keywords: string[];
  /** 归属分类列表（支持条目在多个视图分类下呈现） */
  categories: SlashMenuCategory[];
  /** 是否进入「常用」首屏顶部 6 格高频快捷宫格 */
  quickGrid?: boolean;
  /** 在「常用」无搜索词模式下标记同族聚合归属（提示块 / Mermaid 图表） */
  aggregateFamily?: 'callout' | 'mermaid';
  /** 聚合色点颜色或子胶囊短名称 */
  variantDotColor?: string;
  variantShortZh?: string;
  variantShortEn?: string;
  icon: React.ReactNode;
  run: (editor: Editor, onPickImage: () => void) => void;
}

export interface SlashMenuBuildOptions {
  lang?: 'zh' | 'en';
  docTitle?: string;
  customTemplates?: DocEntry[];
  onInsertTemplateMd?: (markdown: string) => void;
  onInsertCustomTemplate?: (entry: DocEntry) => void;
}

/** 构造对齐 AFFiNE / BlockNote / Milkdown Crepe 的 `/` 斜杠快捷指令目录（含 `/模板` 动态变量片段插入） */
export function buildSlashMenuItems(options?: SlashMenuBuildOptions): SlashMenuItem[] {
  const baseItems: SlashMenuItem[] = [
    {
      id: 'h1',
      labelZh: '一级标题',
      labelEn: 'Heading 1',
      shortLabelZh: 'H1',
      shortLabelEn: 'H1',
      shortcutHint: '#',
      keywords: ['h1', 'heading', 'title', 'bt', 'biaoti', '标题'],
      categories: ['common', 'blocks'],
      quickGrid: true,
      icon: <Heading1 className="w-3.5 h-3.5" />,
      run: (ed) => ed.chain().focus().toggleHeading({ level: 1 }).run(),
    },
    {
      id: 'h2',
      labelZh: '二级标题',
      labelEn: 'Heading 2',
      shortLabelZh: 'H2',
      shortLabelEn: 'H2',
      shortcutHint: '##',
      keywords: ['h2', 'heading', 'bt', 'biaoti', '标题'],
      categories: ['common', 'blocks'],
      quickGrid: true,
      icon: <Heading2 className="w-3.5 h-3.5" />,
      run: (ed) => ed.chain().focus().toggleHeading({ level: 2 }).run(),
    },
    {
      id: 'h3',
      labelZh: '三级标题',
      labelEn: 'Heading 3',
      shortLabelZh: 'H3',
      shortLabelEn: 'H3',
      shortcutHint: '###',
      keywords: ['h3', 'heading', 'bt', 'biaoti', '标题'],
      categories: ['common', 'blocks'],
      quickGrid: true,
      icon: <Heading3 className="w-3.5 h-3.5" />,
      run: (ed) => ed.chain().focus().toggleHeading({ level: 3 }).run(),
    },
    {
      id: 'task',
      labelZh: '任务清单',
      labelEn: 'Task List',
      shortLabelZh: '待办',
      shortLabelEn: 'Todo',
      shortcutHint: '- [ ]',
      keywords: ['todo', 'task', 'check', 'qd', 'qingdan', '清单', '待办'],
      categories: ['common', 'blocks'],
      quickGrid: true,
      icon: <CheckSquare className="w-3.5 h-3.5" />,
      run: (ed) => ed.chain().focus().toggleTaskList().run(),
    },
    {
      id: 'code',
      labelZh: '代码块',
      labelEn: 'Code Block',
      shortLabelZh: '代码',
      shortLabelEn: 'Code',
      shortcutHint: '```',
      keywords: ['code', 'snippet', 'dm', 'daima', '代码'],
      categories: ['common', 'media'],
      quickGrid: true,
      icon: <Code2 className="w-3.5 h-3.5" />,
      run: (ed) => ed.chain().focus().toggleCodeBlock().run(),
    },
    {
      id: 'table',
      labelZh: '表格 (3×3)',
      labelEn: 'Table (3×3)',
      shortLabelZh: '表格',
      shortLabelEn: 'Table',
      shortcutHint: '| | |',
      keywords: ['table', 'grid', 'bg', 'biaoge', '表格'],
      categories: ['common', 'media'],
      quickGrid: true,
      icon: <Table2 className="w-3.5 h-3.5" />,
      run: (ed) => ed.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
    },
    {
      id: 'bullet',
      labelZh: '无序列表',
      labelEn: 'Bullet List',
      shortcutHint: '- ',
      keywords: ['ul', 'bullet', 'list', 'lb', 'liebiao', '列表'],
      categories: ['common', 'blocks'],
      icon: <List className="w-3.5 h-3.5" />,
      run: (ed) => ed.chain().focus().toggleBulletList().run(),
    },
    {
      id: 'ordered',
      labelZh: '有序列表',
      labelEn: 'Numbered List',
      shortcutHint: '1. ',
      keywords: ['ol', 'ordered', 'number', 'list', 'xh', '编号', '步骤'],
      categories: ['common', 'blocks'],
      icon: <ListOrdered className="w-3.5 h-3.5" />,
      run: (ed) => ed.chain().focus().toggleOrderedList().run(),
    },
    {
      id: 'quote',
      labelZh: '引用块',
      labelEn: 'Blockquote',
      shortcutHint: '> ',
      keywords: ['quote', 'blockquote', 'yy', 'yinyong', '引用'],
      categories: ['common', 'blocks'],
      icon: <Quote className="w-3.5 h-3.5" />,
      run: (ed) => ed.chain().focus().toggleBlockquote().run(),
    },
    {
      id: 'image',
      labelZh: '插入图片',
      labelEn: 'Image',
      shortcutHint: '![]()',
      keywords: ['image', 'img', 'pic', 'tp', 'tupian', '图片'],
      categories: ['common', 'media'],
      icon: <ImagePlus className="w-3.5 h-3.5" />,
      run: (_ed, onPickImage) => onPickImage(),
    },
    {
      id: 'hr',
      labelZh: '水平分割线',
      labelEn: 'Divider',
      shortcutHint: '---',
      keywords: ['hr', 'divider', 'line', 'fgx', '分割线'],
      categories: ['common', 'blocks'],
      icon: <Minus className="w-3.5 h-3.5" />,
      run: (ed) => ed.chain().focus().setHorizontalRule().run(),
    },
    {
      id: 'callout-note',
      labelZh: '说明卡片 (NOTE)',
      labelEn: 'Callout · Note',
      shortcutHint: '> [!NOTE]',
      keywords: ['callout', 'note', 'alert', 'info', 'sm', 'shuoming', 'ts', 'tishi', '说明', '提示'],
      categories: ['common', 'blocks'],
      aggregateFamily: 'callout',
      variantDotColor: 'var(--status-sky)',
      variantShortZh: '说明',
      variantShortEn: 'Note',
      icon: <Info className="w-3.5 h-3.5" style={{ color: 'var(--status-sky)' }} />,
      run: (ed) =>
        ed
          .chain()
          .focus()
          .insertContent({
            type: 'callout',
            attrs: { calloutType: 'note', title: '' },
            content: [{ type: 'paragraph' }],
          })
          .run(),
    },
    {
      id: 'callout-tip',
      labelZh: '提示卡片 (TIP)',
      labelEn: 'Callout · Tip',
      shortcutHint: '> [!TIP]',
      keywords: ['callout', 'tip', 'jq', 'jiqiao', 'ts', 'tishi', '提示', '技巧', '建议'],
      categories: ['blocks'],
      aggregateFamily: 'callout',
      variantDotColor: 'var(--status-green)',
      variantShortZh: '提示',
      variantShortEn: 'Tip',
      icon: <Lightbulb className="w-3.5 h-3.5" style={{ color: 'var(--status-green)' }} />,
      run: (ed) =>
        ed
          .chain()
          .focus()
          .insertContent({
            type: 'callout',
            attrs: { calloutType: 'tip', title: '' },
            content: [{ type: 'paragraph' }],
          })
          .run(),
    },
    {
      id: 'callout-important',
      labelZh: '重要卡片 (IMPORTANT)',
      labelEn: 'Callout · Important',
      shortcutHint: '> [!IMPORTANT]',
      keywords: ['callout', 'important', 'zy', 'zhongyao', '重要'],
      categories: ['blocks'],
      aggregateFamily: 'callout',
      variantDotColor: 'var(--callout-purple)',
      variantShortZh: '重要',
      variantShortEn: 'Imp',
      icon: <Flame className="w-3.5 h-3.5" style={{ color: 'var(--callout-purple)' }} />,
      run: (ed) =>
        ed
          .chain()
          .focus()
          .insertContent({
            type: 'callout',
            attrs: { calloutType: 'important', title: '' },
            content: [{ type: 'paragraph' }],
          })
          .run(),
    },
    {
      id: 'callout-warning',
      labelZh: '注意卡片 (WARNING)',
      labelEn: 'Callout · Warning',
      shortcutHint: '> [!WARNING]',
      keywords: ['callout', 'warning', 'warn', 'zy', 'zhuyi', 'jg', 'jinggao', '注意', '警告'],
      categories: ['blocks'],
      aggregateFamily: 'callout',
      variantDotColor: 'var(--status-orange)',
      variantShortZh: '注意',
      variantShortEn: 'Warn',
      icon: <AlertTriangle className="w-3.5 h-3.5" style={{ color: 'var(--status-orange)' }} />,
      run: (ed) =>
        ed
          .chain()
          .focus()
          .insertContent({
            type: 'callout',
            attrs: { calloutType: 'warning', title: '' },
            content: [{ type: 'paragraph' }],
          })
          .run(),
    },
    {
      id: 'callout-caution',
      labelZh: '警示卡片 (CAUTION)',
      labelEn: 'Callout · Caution',
      shortcutHint: '> [!CAUTION]',
      keywords: ['callout', 'caution', 'danger', 'js', 'jingshi', '警示', '警告', '危险'],
      categories: ['blocks'],
      aggregateFamily: 'callout',
      variantDotColor: 'var(--status-red)',
      variantShortZh: '警示',
      variantShortEn: 'Caut',
      icon: <AlertOctagon className="w-3.5 h-3.5" style={{ color: 'var(--status-red)' }} />,
      run: (ed) =>
        ed
          .chain()
          .focus()
          .insertContent({
            type: 'callout',
            attrs: { calloutType: 'caution', title: '' },
            content: [{ type: 'paragraph' }],
          })
          .run(),
    },
    {
      id: 'mermaid-flow',
      labelZh: 'Mermaid 流程图',
      labelEn: 'Mermaid Flowchart',
      shortcutHint: '```mermaid',
      keywords: ['mermaid', 'diagram', 'flow', 'chart', 'lct', 'tb', '图表', '流程图'],
      categories: ['common', 'media'],
      aggregateFamily: 'mermaid',
      variantShortZh: '流程',
      variantShortEn: 'Flow',
      icon: <GitBranch className="w-3.5 h-3.5" />,
      run: (ed) =>
        ed
          .chain()
          .focus()
          .insertContent({
            type: 'codeBlock',
            attrs: { language: 'mermaid' },
            content: [
              {
                type: 'text',
                text: 'flowchart LR\n  A["开始"] --> B{"条件判断"}\n  B -->|是| C["执行方案"]\n  B -->|否| D["记录备忘"]',
              },
            ],
          })
          .run(),
    },
    {
      id: 'mermaid-sequence',
      labelZh: 'Mermaid 时序图',
      labelEn: 'Mermaid Sequence',
      shortcutHint: 'sequence',
      keywords: ['mermaid', 'sequence', 'sxt', '时序图', '图表'],
      categories: ['media'],
      aggregateFamily: 'mermaid',
      variantShortZh: '时序',
      variantShortEn: 'Seq',
      icon: <Workflow className="w-3.5 h-3.5" />,
      run: (ed) =>
        ed
          .chain()
          .focus()
          .insertContent({
            type: 'codeBlock',
            attrs: { language: 'mermaid' },
            content: [
              {
                type: 'text',
                text: 'sequenceDiagram\n  participant U as 用户\n  participant S as 服务端\n  U->>S: 发起请求\n  S-->>U: 返回结果',
              },
            ],
          })
          .run(),
    },
    {
      id: 'mermaid-mindmap',
      labelZh: 'Mermaid 思维导图',
      labelEn: 'Mermaid Mindmap',
      shortcutHint: 'mindmap',
      keywords: ['mermaid', 'mindmap', 'swdt', '脑图', '思维导图', '图表'],
      categories: ['media'],
      aggregateFamily: 'mermaid',
      variantShortZh: '导图',
      variantShortEn: 'Mind',
      icon: <Network className="w-3.5 h-3.5" />,
      run: (ed) =>
        ed
          .chain()
          .focus()
          .insertContent({
            type: 'codeBlock',
            attrs: { language: 'mermaid' },
            content: [
              {
                type: 'text',
                text: 'mindmap\n  root((核心主题))\n    模块一\n      要点 A\n      要点 B\n    模块二\n      行动项',
              },
            ],
          })
          .run(),
    },
    {
      id: 'math-block',
      labelZh: '数学公式块',
      labelEn: 'Math Block (KaTeX)',
      shortcutHint: '$$',
      keywords: ['math', 'katex', 'latex', 'formula', 'gs', 'gongshi', '公式'],
      categories: ['common', 'media'],
      icon: <Sigma className="w-3.5 h-3.5" />,
      run: (ed) =>
        ed
          .chain()
          .focus()
          .insertContent({
            type: 'mathBlock',
            attrs: { latex: 'E = mc^2', autoEdit: true },
          })
          .run(),
    },
    {
      id: 'math-inline',
      labelZh: '行内数学公式',
      labelEn: 'Inline Math',
      shortcutHint: '$…$',
      keywords: ['math', 'inline', 'katex', 'latex', 'hngs', '行内公式', '公式'],
      categories: ['media'],
      icon: <Sigma className="w-3.5 h-3.5" />,
      run: (ed) =>
        ed
          .chain()
          .focus()
          .insertContent({
            type: 'mathInline',
            attrs: { latex: 'a^2 + b^2 = c^2' },
          })
          .run(),
    },
    {
      id: 'details',
      labelZh: '折叠详情块',
      labelEn: 'Collapsible Details',
      shortcutHint: '<details>',
      keywords: ['details', 'collapse', 'toggle', 'fold', 'zd', 'zhedie', '折叠'],
      categories: ['blocks', 'utility'],
      icon: <ChevronRightSquare className="w-3.5 h-3.5" />,
      run: (ed) =>
        ed
          .chain()
          .focus()
          .insertContent({
            type: 'detailsBlock',
            attrs: { summary: '点击展开详情', open: true },
            content: [{ type: 'paragraph' }],
          })
          .run(),
    },
    {
      id: 'toc',
      labelZh: '文内目录',
      labelEn: 'Inline TOC',
      shortcutHint: '[TOC]',
      keywords: ['toc', 'outline', 'ml', 'mulu', '目录'],
      categories: ['utility'],
      icon: <ListTree className="w-3.5 h-3.5" />,
      run: (ed) => ed.chain().focus().insertContent({ type: 'inlineToc' }).run(),
    },
    {
      id: 'frontmatter',
      labelZh: '文档属性头 (YAML)',
      labelEn: 'YAML Frontmatter',
      shortcutHint: '---yaml',
      keywords: ['yaml', 'frontmatter', 'meta', 'sx', 'shuxing', '属性'],
      categories: ['utility'],
      icon: <FileCode2 className="w-3.5 h-3.5" />,
      run: (ed) => {
        // 避免在已有前置元数据头的文档顶部重复插入第二个属性头
        if (ed.state.doc.firstChild?.type.name === 'frontmatter') {
          ed.commands.focus('start');
          return;
        }
        ed.chain()
          .focus()
          .insertContentAt(0, {
            type: 'frontmatter',
            attrs: { raw: `date: ${todayStr()}\ntags: []` },
          })
          .run();
      },
    },
    {
      id: 'kbd',
      labelZh: '键盘键帽',
      labelEn: 'Keyboard Key',
      shortcutHint: '<kbd>',
      keywords: ['kbd', 'key', 'shortcut', 'jm', 'jianmao', '键帽', '快捷键'],
      categories: ['utility'],
      icon: <Keyboard className="w-3.5 h-3.5" />,
      run: (ed) =>
        ed
          .chain()
          .focus()
          .insertContent({
            type: 'text',
            text: '⌘K',
            marks: [{ type: 'kbd' }],
          })
          .run(),
    },
    {
      id: 'footnote',
      labelZh: '插入脚注',
      labelEn: 'Footnote',
      shortcutHint: '[^1]',
      keywords: ['footnote', 'fn', 'ref', 'jz', 'jiaozhu', '脚注', '注释'],
      categories: ['utility'],
      icon: <Bookmark className="w-3.5 h-3.5" />,
      run: (ed) => {
        // 扫描已使用的脚注编号，分配下一个未占用的数字编号并同步创建/追加文末脚注定义
        const usedIds = new Set<string>();
        let footnotesPos: number | null = null;
        let existingDefs: Array<{ id: string; text: string }> = [];
        ed.state.doc.descendants((node, pos) => {
          if (node.type.name === 'footnoteRef' && typeof node.attrs.fnId === 'string') {
            usedIds.add(node.attrs.fnId);
          } else if (node.type.name === 'footnotes') {
            footnotesPos = pos;
            if (Array.isArray(node.attrs.defs)) {
              existingDefs = (node.attrs.defs as Array<{ id: string; text: string }>).map((d) => {
                if (d && typeof d.id === 'string') usedIds.add(d.id);
                return d;
              });
            }
          }
        });
        let nextNum = 1;
        while (usedIds.has(String(nextNum))) {
          nextNum += 1;
        }
        const nextId = String(nextNum);
        ed.chain()
          .focus()
          .insertContent({ type: 'footnoteRef', attrs: { fnId: nextId } })
          .run();
        // 在更新后的文档中重新定位或追加文末 footnotes 节点
        let latestPos: number | null = null;
        let latestDefs: Array<{ id: string; text: string }> = existingDefs;
        ed.state.doc.descendants((node, pos) => {
          if (node.type.name === 'footnotes') {
            latestPos = pos;
            if (Array.isArray(node.attrs.defs)) {
              latestDefs = node.attrs.defs as Array<{ id: string; text: string }>;
            }
          }
        });
        const nextDefs = [...latestDefs, { id: nextId, text: '' }];
        if (latestPos !== null && footnotesPos !== null) {
          const curNode = ed.state.doc.nodeAt(latestPos);
          if (curNode) {
            ed.view.dispatch(
              ed.state.tr.setNodeMarkup(latestPos, undefined, { ...curNode.attrs, defs: nextDefs }),
            );
          }
        } else {
          ed.chain()
            .insertContentAt(ed.state.doc.content.size, {
              type: 'footnotes',
              attrs: { defs: nextDefs },
            })
            .run();
        }
      },
    },
    {
      id: 'date',
      labelZh: '今日日期',
      labelEn: "Today's Date",
      shortcutHint: 'YYYY-MM-DD',
      keywords: ['date', 'today', 'rq', 'riqi', '日期', '今天'],
      categories: ['utility'],
      icon: <Calendar className="w-3.5 h-3.5" />,
      run: (ed) => ed.chain().focus().insertContent(todayStr()).run(),
    },
    {
      id: 'datetime',
      labelZh: '当前日期时间',
      labelEn: 'Current Date & Time',
      shortcutHint: 'HH:mm',
      keywords: ['datetime', 'time', 'now', 'sj', 'shijian', '时间', '日期时间'],
      categories: ['utility'],
      icon: <Clock className="w-3.5 h-3.5" />,
      run: (ed) => ed.chain().focus().insertContent(nowDateTimeStr()).run(),
    },
  ];

  const onInsertTemplateMd = options?.onInsertTemplateMd;
  if (onInsertTemplateMd) {
    const lang: 'zh' | 'en' = options?.lang === 'en' ? 'en' : 'zh';
    const docTitle = options?.docTitle || (lang === 'en' ? 'Untitled' : '未命名文档');
    const builtinSnippets: Array<{
      kind: DocTemplateKind;
      labelZh: string;
      labelEn: string;
      keywords: string[];
    }> = [
      {
        kind: 'daily',
        labelZh: '模板 · 今日日常记录',
        labelEn: 'Template · Daily Note',
        keywords: ['template', 'tpl', 'mb', 'moban', '模板', 'daily', 'rj', '日常', '日志'],
      },
      {
        kind: 'meeting',
        labelZh: '模板 · 会议纪要',
        labelEn: 'Template · Meeting Notes',
        keywords: ['template', 'tpl', 'mb', 'moban', '模板', 'meeting', 'hy', '会议', '纪要'],
      },
      {
        kind: 'tech',
        labelZh: '模板 · 技术方案设计',
        labelEn: 'Template · Tech Design Spec',
        keywords: ['template', 'tpl', 'mb', 'moban', '模板', 'tech', 'spec', 'js', '技术', '方案'],
      },
      {
        kind: 'troubleshoot',
        labelZh: '模板 · 故障排查复盘',
        labelEn: 'Template · Incident Postmortem',
        keywords: ['template', 'tpl', 'mb', 'moban', '模板', 'incident', 'gz', '故障', '排查', '复盘'],
      },
      {
        kind: 'reading',
        labelZh: '模板 · 读书 / 论文笔记',
        labelEn: 'Template · Reading Notes',
        keywords: ['template', 'tpl', 'mb', 'moban', '模板', 'reading', 'ds', '读书', '论文', '笔记'],
      },
    ];

    for (const snip of builtinSnippets) {
      baseItems.push({
        id: `tpl-${snip.kind}`,
        labelZh: snip.labelZh,
        labelEn: snip.labelEn,
        shortcutHint: '{{date}}',
        keywords: snip.keywords,
        categories: ['utility'],
        icon: <FileText className="w-3.5 h-3.5" />,
        run: () => {
          const built = buildDocTemplate(snip.kind, todayStr(), lang);
          const rendered = renderDocTemplateVariables(built.content, {
            title: docTitle,
            date: new Date(),
            lang,
          });
          onInsertTemplateMd(rendered);
        },
      });
    }

    const customTemplates = options?.customTemplates ?? [];
    const onInsertCustomTemplate = options?.onInsertCustomTemplate;
    if (onInsertCustomTemplate && customTemplates.length > 0) {
      for (const tplEntry of customTemplates) {
        const cleanName = stripMdExtension(tplEntry.name);
        baseItems.push({
          id: `tpl-custom-${tplEntry.relPath}`,
          labelZh: `模板 · ${cleanName}`,
          labelEn: `Template · ${cleanName}`,
          shortcutHint: '_templates',
          keywords: ['template', 'tpl', 'custom', 'mb', 'moban', '模板', cleanName.toLowerCase()],
          categories: ['utility'],
          icon: <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />,
          run: () => onInsertCustomTemplate(tplEntry),
        });
      }
    }
  }

  return baseItems;
}

/** 筛选斜杠指令候选列表（有关键词跨全部分类匹配；常用首屏将 6 格高频宫格排在最前，确保纯键盘方向键可无缝触达） */
export function filterSlashMenuItems(
  items: SlashMenuItem[],
  query: string,
  category: SlashMenuCategory = 'common',
): SlashMenuItem[] {
  const q = query.trim().toLowerCase();
  if (q) {
    return items.filter(
      (item) =>
        item.labelZh.toLowerCase().includes(q) ||
        item.labelEn.toLowerCase().includes(q) ||
        item.keywords.some((kw) => kw.includes(q)),
    );
  }
  if (category === 'common') {
    const quick = items.filter((item) => item.quickGrid);
    const rest = items.filter((item) => item.categories.includes('common') && !item.quickGrid);
    return [...quick, ...rest];
  }
  return items.filter((item) => item.categories.includes(category));
}

interface DocSlashMenuProps {
  query: string;
  category: SlashMenuCategory;
  position: { top: number; left: number };
  activeIndex: number;
  /** 停在聚合行（提示块 / Mermaid）时通过 ←/→ 选中的子变体索引 */
  activeVariantIndex?: number;
  /** 鼠键交互源锁：键盘导航后置为 true，避免列表滚动时静态光标抢高亮，待真实鼠标位移后自动解锁 */
  keyboardNavLocked?: boolean;
  onUnlockKeyboardNav?: () => void;
  lang: 'zh' | 'en';
  allItems: SlashMenuItem[];
  items: SlashMenuItem[];
  onChangeCategory: (cat: SlashMenuCategory) => void;
  onSelect: (item: SlashMenuItem) => void;
  onHoverIndex: (idx: number) => void;
}

/** L3 毛玻璃紧凑分类聚合型斜杠快捷指令浮层面板（对齐 AFFiNE / BlockNote / Milkdown Crepe） */
export function DocSlashMenu({
  query,
  category,
  position,
  activeIndex,
  activeVariantIndex = 0,
  keyboardNavLocked = false,
  onUnlockKeyboardNav,
  lang,
  allItems,
  items,
  onChangeCategory,
  onSelect,
  onHoverIndex,
}: DocSlashMenuProps) {
  const zh = lang !== 'en';
  const menuRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const lastPointerPosRef = useRef<{ x: number; y: number } | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const isSearching = query.trim().length > 0;
  const showQuickGrid = !isSearching && category === 'common';

  const quickGridItems = useMemo(
    () => (showQuickGrid ? items.filter((item) => item.quickGrid) : []),
    [items, showQuickGrid],
  );
  const listItems = useMemo(
    () => (showQuickGrid ? items.filter((item) => !item.quickGrid) : items),
    [items, showQuickGrid],
  );
  const listOffset = showQuickGrid ? quickGridItems.length : 0;
  const calloutVariants = useMemo(
    () => allItems.filter((item) => item.aggregateFamily === 'callout'),
    [allItems],
  );
  const mermaidVariants = useMemo(
    () => allItems.filter((item) => item.aggregateFamily === 'mermaid'),
    [allItems],
  );

  useEffect(() => {
    const el = listRef.current?.querySelector(`[data-slash-idx="${activeIndex}"]`);
    if (el) {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex]);

  // 实测菜单真实宽高计算上下翻转与视口边界钳位，避免短搜索结果错误上翻悬空
  useLayoutEffect(() => {
    const compute = () => {
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
      const menuW = menuRef.current?.offsetWidth || 308;
      const menuH = menuRef.current?.offsetHeight || 200;
      const left = Math.max(12, Math.min(position.left, vw - menuW - 12));
      let top = position.top + 6;
      if (top + menuH > vh - 12) {
        const flipped = position.top - menuH - 28;
        top = flipped >= 12 ? flipped : Math.max(12, vh - menuH - 12);
      }
      setCoords({ top, left });
    };
    compute();
    window.addEventListener('resize', compute);
    return () => window.removeEventListener('resize', compute);
  }, [position, query, category, items.length]);

  const panel = (
    <div
      ref={menuRef}
      style={{
        position: 'fixed',
        top: coords ? coords.top : -9999,
        left: coords ? coords.left : -9999,
        visibility: coords ? 'visible' : 'hidden',
        zIndex: 45,
        width: 308,
      }}
      onMouseDown={(e) => e.preventDefault()}
      onPointerMove={(e) => {
        const prev = lastPointerPosRef.current;
        if (!prev) {
          lastPointerPosRef.current = { x: e.clientX, y: e.clientY };
          return;
        }
        if (Math.abs(e.clientX - prev.x) + Math.abs(e.clientY - prev.y) >= 3) {
          lastPointerPosRef.current = { x: e.clientX, y: e.clientY };
          if (keyboardNavLocked) {
            onUnlockKeyboardNav?.();
          }
        }
      }}
      className="rounded-[12px] p-1.5 ap-glass-float select-none"
    >
      {/* 顶栏：空查询显示横向分类速切胶囊（Tab 键秒切）；输入关键词时转为实时检索提示 */}
      {isSearching ? (
        <div
          className="px-2 py-1 text-[10.5px] font-semibold flex items-center justify-between"
          style={{ color: 'var(--text-4)' }}
        >
          <span>{zh ? '全局匹配命令' : 'Matching commands'}</span>
          <span className="font-mono text-[10.5px]" style={{ color: 'var(--accent)' }}>
            /{query}
          </span>
        </div>
      ) : (
        <div
          className="flex items-center gap-0.5 pb-1.5 mb-1"
          style={{ borderBottom: '1px solid var(--hairline-soft)' }}
        >
          {SLASH_MENU_CATEGORIES.map((cat) => {
            const selected = cat.id === category;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => onChangeCategory(cat.id)}
                className="flex-1 h-6 px-1.5 rounded-[6px] text-[11px] font-medium truncate ap-ease"
                style={{
                  background: selected ? 'var(--accent-soft)' : 'transparent',
                  color: selected ? 'var(--accent)' : 'var(--text-3)',
                }}
              >
                {zh ? cat.labelZh : cat.labelEn}
              </button>
            );
          })}
        </div>
      )}

      {/* 常用首屏顶部 6 格高频快捷图标宫格（H1 / H2 / H3 / 待办 / 代码 / 表格，支持键盘方向键直达） */}
      {showQuickGrid && quickGridItems.length > 0 && (
        <div
          className="grid grid-cols-6 gap-1 pb-1.5 mb-1"
          style={{ borderBottom: '1px solid var(--hairline-soft)' }}
        >
          {quickGridItems.map((item, gridIdx) => {
            const active = gridIdx === activeIndex;
            return (
              <button
                key={item.id}
                type="button"
                title={`${zh ? item.labelZh : item.labelEn}${item.shortcutHint ? ` (${item.shortcutHint})` : ''}`}
                onMouseEnter={() => {
                  if (!keyboardNavLocked) onHoverIndex(gridIdx);
                }}
                onClick={() => onSelect(item)}
                className="h-9 rounded-[7px] flex flex-col items-center justify-center gap-0.5 hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] ap-ease"
                style={{
                  background: active ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                  color: active ? 'var(--accent)' : 'var(--text-2)',
                  outline: active ? '1.5px solid var(--accent)' : 'none',
                }}
              >
                {item.icon}
                <span className="text-[9.5px] font-medium leading-none">
                  {zh ? (item.shortLabelZh ?? item.labelZh) : (item.shortLabelEn ?? item.labelEn)}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* 紧凑单行命令列表（32px 行高，空查询「常用」页自动聚合 5 色提示块与 3 类 Mermaid） */}
      <div ref={listRef} className="max-h-[268px] overflow-y-auto space-y-0.5 pr-0.5">
        {listItems.length === 0 && quickGridItems.length === 0 ? (
          <div className="px-2.5 py-4 text-center text-[12px]" style={{ color: 'var(--text-4)' }}>
            {zh ? '未找到匹配命令' : 'No matching commands'}
          </div>
        ) : (
          listItems.map((item, idx) => {
            const navIdx = listOffset + idx;
            const active = navIdx === activeIndex;
            const isAggregatedCallout = showQuickGrid && item.id === 'callout-note';
            const isAggregatedMermaid = showQuickGrid && item.id === 'mermaid-flow';

            let rowTitle = zh ? item.labelZh : item.labelEn;
            if (isAggregatedCallout) {
              rowTitle = zh ? '高亮提示块' : 'Callout';
            } else if (isAggregatedMermaid) {
              rowTitle = zh ? 'Mermaid 图表' : 'Mermaid Diagram';
            }

            return (
              <div
                key={item.id}
                data-slash-idx={navIdx}
                onMouseEnter={() => {
                  if (!keyboardNavLocked) onHoverIndex(navIdx);
                }}
                onClick={() => onSelect(item)}
                role="button"
                tabIndex={-1}
                className="w-full h-8 px-2 rounded-[7px] flex items-center gap-2 text-left cursor-pointer ap-ease"
                style={{
                  background: active ? 'var(--accent-soft)' : 'transparent',
                  color: active ? 'var(--accent)' : 'var(--text-1)',
                }}
              >
                <span
                  className="w-5 h-5 rounded-[5px] inline-flex items-center justify-center shrink-0"
                  style={{
                    background: active ? 'var(--bg-card)' : 'var(--bg-subtle)',
                    color: active ? 'var(--accent)' : 'var(--text-2)',
                  }}
                >
                  {item.icon}
                </span>
                <span className="text-[12.5px] font-medium truncate flex-1 min-w-0">
                  {rowTitle}
                </span>

                {/* 5 色提示块同族横向微色点直选 */}
                {isAggregatedCallout && (
                  <div
                    className="inline-flex items-center gap-1 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {calloutVariants.map((variant, vIdx) => {
                      const variantActive = active && vIdx === activeVariantIndex % calloutVariants.length;
                      return (
                        <button
                          key={variant.id}
                          type="button"
                          title={zh ? variant.labelZh : variant.labelEn}
                          onClick={() => onSelect(variant)}
                          className="w-4 h-4 rounded-full inline-flex items-center justify-center hover:scale-115 ap-ease"
                          style={{
                            background: 'var(--bg-card)',
                            border: variantActive
                              ? '1.5px solid var(--accent)'
                              : '1px solid var(--hairline-soft)',
                            transform: variantActive ? 'scale(1.16)' : undefined,
                          }}
                        >
                          <span
                            className="w-2.5 h-2.5 rounded-full"
                            style={{ background: variant.variantDotColor || 'var(--accent)' }}
                          />
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* 3 种 Mermaid 模板同族横向子胶囊直选 */}
                {isAggregatedMermaid && (
                  <div
                    className="inline-flex items-center gap-1 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {mermaidVariants.map((variant, vIdx) => {
                      const variantActive = active && vIdx === activeVariantIndex % mermaidVariants.length;
                      return (
                        <button
                          key={variant.id}
                          type="button"
                          title={zh ? variant.labelZh : variant.labelEn}
                          onClick={() => onSelect(variant)}
                          className="px-1.5 h-5 rounded-[5px] text-[10px] font-medium hover:bg-[var(--accent)] hover:text-white ap-ease"
                          style={{
                            background: variantActive ? 'var(--accent)' : 'var(--bg-card)',
                            color: variantActive ? '#fff' : 'var(--text-2)',
                            border: variantActive
                              ? '1px solid var(--accent)'
                              : '1px solid var(--hairline-soft)',
                          }}
                        >
                          {zh ? variant.variantShortZh : variant.variantShortEn}
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* 普通行右侧原生 Markdown 语法速记角标 */}
                {!isAggregatedCallout && !isAggregatedMermaid && item.shortcutHint && (
                  <span
                    className="text-[10.5px] font-mono shrink-0"
                    style={{ color: active ? 'var(--accent)' : 'var(--text-4)' }}
                  >
                    {item.shortcutHint}
                  </span>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* 底部极简键盘操作提示 */}
      {!isSearching && (
        <div
          className="mt-1 pt-1 px-1.5 flex items-center justify-between text-[10px]"
          style={{ borderTop: '1px solid var(--hairline-soft)', color: 'var(--text-4)' }}
        >
          <span>{zh ? 'Tab 切分类 · ←/→ 选变体 · 键入搜全部' : 'Tab: category · ←/→ variant · Type to search'}</span>
          <span>↵</span>
        </div>
      )}
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(panel, document.body) : panel;
}
