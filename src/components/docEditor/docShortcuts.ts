import { isImeComposing } from '@/hooks/useDialogA11y';

export type DocShortcutGroupId = 'inline' | 'headings' | 'blocks' | 'lines' | 'views';

export interface DocShortcutItem {
  id: string;
  group: DocShortcutGroupId;
  labelZh: string;
  labelEn: string;
  /** macOS 原生快捷键（严格对齐 Typora 默认键位） */
  mac: string;
  /** Windows / Linux 原生快捷键（严格对齐 Typora 默认键位） */
  win: string;
  keywords: string[];
}

export type DocEditorShortcutAction =
  | 'bold'
  | 'italic'
  | 'underline'
  | 'strike'
  | 'code'
  | 'link'
  | 'image'
  | 'clearFormat'
  | 'paragraph'
  | 'heading1'
  | 'heading2'
  | 'heading3'
  | 'heading4'
  | 'heading5'
  | 'heading6'
  | 'headingPromote'
  | 'headingDemote'
  | 'orderedList'
  | 'bulletList'
  | 'taskList'
  | 'toggleTaskCheck'
  | 'blockquote'
  | 'codeBlock'
  | 'mathBlock'
  | 'table'
  | 'moveBlockUp'
  | 'moveBlockDown'
  | 'duplicateBlock'
  | 'deleteBlock'
  | 'prevHeading'
  | 'nextHeading';

export const DOC_SHORTCUT_GROUPS: ReadonlyArray<{
  id: DocShortcutGroupId;
  labelZh: string;
  labelEn: string;
}> = [
  { id: 'inline', labelZh: '行内格式 (Typora)', labelEn: 'Format (Typora)' },
  { id: 'headings', labelZh: '段落与标题 (Typora)', labelEn: 'Paragraph & Headings' },
  { id: 'blocks', labelZh: '列表与块元素 (Typora)', labelEn: 'Lists & Blocks' },
  { id: 'lines', labelZh: '行块操控与粘贴', labelEn: 'Lines & Clipboard' },
  { id: 'views', labelZh: '视图与工作区', labelEn: 'View & Workspace' },
];

/**
 * 知识库全量快捷键单一事实源（严格 100% 对齐 Typora 原生默认键位，区分 macOS 与 Windows）：
 * 供物理键码解析、工具栏提示、命令面板与快捷键速查浮窗共同消费。
 */
export const DOC_SHORTCUT_CATALOG: ReadonlyArray<DocShortcutItem> = [
  // 行内格式（Typora Format 菜单）
  {
    id: 'bold',
    group: 'inline',
    labelZh: '加粗',
    labelEn: 'Bold',
    mac: 'Mod+B',
    win: 'Mod+B',
    keywords: ['bold', 'strong', 'jc', 'jiacu', '加粗', '粗体'],
  },
  {
    id: 'italic',
    group: 'inline',
    labelZh: '斜体',
    labelEn: 'Italic',
    mac: 'Mod+I',
    win: 'Mod+I',
    keywords: ['italic', 'em', 'xt', 'xieti', '斜体'],
  },
  {
    id: 'underline',
    group: 'inline',
    labelZh: '下划线',
    labelEn: 'Underline',
    mac: 'Mod+U',
    win: 'Mod+U',
    keywords: ['underline', 'xhx', 'xiahuaxian', '下划线'],
  },
  {
    id: 'code',
    group: 'inline',
    labelZh: '行内代码',
    labelEn: 'Inline Code',
    mac: 'Mod+Shift+`',
    win: 'Mod+Shift+`',
    keywords: ['code', 'inline', 'dm', 'daima', '代码'],
  },
  {
    id: 'strike',
    group: 'inline',
    labelZh: '删除线',
    labelEn: 'Strikethrough',
    mac: 'Ctrl+Shift+`',
    win: 'Alt+Shift+5',
    keywords: ['strike', 'del', 'scx', 'shanchuxian', '删除线'],
  },
  {
    id: 'link',
    group: 'inline',
    labelZh: '插入 / 编辑链接',
    labelEn: 'Hyperlink',
    mac: 'Mod+K',
    win: 'Mod+K',
    keywords: ['link', 'url', 'href', 'lj', 'lianjie', '链接'],
  },
  {
    id: 'image',
    group: 'inline',
    labelZh: '插入图片',
    labelEn: 'Insert Image',
    mac: 'Ctrl+Mod+I',
    win: 'Mod+Shift+I',
    keywords: ['image', 'img', 'pic', 'tp', 'tupian', '图片'],
  },
  {
    id: 'clearFormat',
    group: 'inline',
    labelZh: '清除样式',
    labelEn: 'Clear Format',
    mac: 'Mod+\\',
    win: 'Mod+\\',
    keywords: ['clear', 'plain', 'format', 'qc', 'qingchu', '清除样式', '清除格式'],
  },

  // 段落与标题（Typora Paragraph 菜单）
  {
    id: 'heading1',
    group: 'headings',
    labelZh: '一级标题 (H1)',
    labelEn: 'Heading 1',
    mac: 'Mod+1',
    win: 'Mod+1',
    keywords: ['h1', 'heading', 'bt', '标题'],
  },
  {
    id: 'heading2',
    group: 'headings',
    labelZh: '二级标题 (H2)',
    labelEn: 'Heading 2',
    mac: 'Mod+2',
    win: 'Mod+2',
    keywords: ['h2', 'heading', 'bt', '标题'],
  },
  {
    id: 'heading3',
    group: 'headings',
    labelZh: '三级标题 (H3)',
    labelEn: 'Heading 3',
    mac: 'Mod+3',
    win: 'Mod+3',
    keywords: ['h3', 'heading', 'bt', '标题'],
  },
  {
    id: 'heading4',
    group: 'headings',
    labelZh: '四至六级标题 (H4–H6)',
    labelEn: 'Headings 4–6',
    mac: 'Mod+4..6',
    win: 'Mod+4..6',
    keywords: ['h4', 'h5', 'h6', 'heading', '标题'],
  },
  {
    id: 'paragraph',
    group: 'headings',
    labelZh: '普通正文段落',
    labelEn: 'Paragraph',
    mac: 'Mod+0',
    win: 'Mod+0',
    keywords: ['paragraph', 'text', 'zw', 'zhengwen', '正文', '段落'],
  },
  {
    id: 'headingPromote',
    group: 'headings',
    labelZh: '提升标题级别',
    labelEn: 'Increase Heading Level',
    mac: 'Mod+=',
    win: 'Mod+=',
    keywords: ['heading', 'promote', 'upgrade', 'sj', '升级', '标题'],
  },
  {
    id: 'headingDemote',
    group: 'headings',
    labelZh: '降低标题级别',
    labelEn: 'Decrease Heading Level',
    mac: 'Mod+-',
    win: 'Mod+-',
    keywords: ['heading', 'demote', 'downgrade', 'jj', '降级', '标题'],
  },

  // 列表与块元素（Typora Paragraph 菜单）
  {
    id: 'orderedList',
    group: 'blocks',
    labelZh: '有序列表',
    labelEn: 'Ordered List',
    mac: 'Mod+Alt+O',
    win: 'Mod+Shift+[',
    keywords: ['ordered', 'number', 'list', 'ol', 'yx', 'youxu', '有序列表', '编号'],
  },
  {
    id: 'bulletList',
    group: 'blocks',
    labelZh: '无序列表',
    labelEn: 'Unordered List',
    mac: 'Mod+Alt+U',
    win: 'Mod+Shift+]',
    keywords: ['bullet', 'unordered', 'list', 'ul', 'wx', 'wuxu', '无序列表'],
  },
  {
    id: 'taskList',
    group: 'blocks',
    labelZh: '任务清单（亦可键入 `- [ ] `）',
    labelEn: 'Task List (or type `- [ ] `)',
    mac: 'Mod+Alt+X',
    win: 'Mod+Alt+X',
    keywords: ['task', 'todo', 'checklist', 'qd', 'qingdan', '任务清单', '待办'],
  },
  {
    id: 'toggleTaskCheck',
    group: 'blocks',
    labelZh: '勾选 / 取消当前待办项',
    labelEn: 'Toggle Task Checkbox',
    mac: 'Mod+Enter',
    win: 'Mod+Enter',
    keywords: ['check', 'todo', 'task', 'done', 'gx', '勾选', '完成'],
  },
  {
    id: 'blockquote',
    group: 'blocks',
    labelZh: '引用块',
    labelEn: 'Quote',
    mac: 'Mod+Alt+Q',
    win: 'Mod+Shift+Q',
    keywords: ['quote', 'blockquote', 'yy', 'yinyong', '引用'],
  },
  {
    id: 'codeBlock',
    group: 'blocks',
    labelZh: '代码块',
    labelEn: 'Code Fences',
    mac: 'Mod+Alt+C',
    win: 'Mod+Shift+K',
    keywords: ['codeblock', 'fence', 'dmk', '代码块'],
  },
  {
    id: 'mathBlock',
    group: 'blocks',
    labelZh: '数学公式块',
    labelEn: 'Math Block',
    mac: 'Mod+Alt+B',
    win: 'Mod+Shift+M',
    keywords: ['math', 'latex', 'katex', 'gs', 'gongshi', '公式'],
  },
  {
    id: 'table',
    group: 'blocks',
    labelZh: '插入表格',
    labelEn: 'Insert Table',
    mac: 'Mod+Alt+T',
    win: 'Mod+T',
    keywords: ['table', 'grid', 'bg', 'biaoge', '表格'],
  },

  // 行块操控与粘贴
  {
    id: 'pastePlain',
    group: 'lines',
    labelZh: '粘贴为纯文本',
    labelEn: 'Paste as Plain Text',
    mac: 'Mod+Shift+V',
    win: 'Mod+Shift+V',
    keywords: ['paste', 'plain', 'zt', '粘贴', '纯文本'],
  },
  {
    id: 'moveBlockUp',
    group: 'lines',
    labelZh: '上移当前段落 / 行',
    labelEn: 'Move Block / Line Up',
    mac: 'Alt+ArrowUp',
    win: 'Alt+ArrowUp',
    keywords: ['move', 'up', 'sy', '上移'],
  },
  {
    id: 'moveBlockDown',
    group: 'lines',
    labelZh: '下移当前段落 / 行',
    labelEn: 'Move Block / Line Down',
    mac: 'Alt+ArrowDown',
    win: 'Alt+ArrowDown',
    keywords: ['move', 'down', 'xy', '下移'],
  },
  {
    id: 'duplicateBlock',
    group: 'lines',
    labelZh: '向下复制当前行 / 块',
    labelEn: 'Duplicate Line / Block',
    mac: 'Mod+Shift+D',
    win: 'Mod+Shift+D',
    keywords: ['duplicate', 'copy', 'fz', 'fuzhi', '复制行', '复制块'],
  },
  {
    id: 'deleteBlock',
    group: 'lines',
    labelZh: '删除当前行 / 块',
    labelEn: 'Delete Line / Block',
    mac: 'Mod+Shift+Backspace',
    win: 'Mod+Shift+Backspace',
    keywords: ['delete', 'remove', 'sc', 'shanchu', '删除行', '删除块'],
  },
  {
    id: 'prevHeading',
    group: 'lines',
    labelZh: '跳至上一章节标题',
    labelEn: 'Jump to Previous Heading',
    mac: 'Mod+Alt+ArrowUp',
    win: 'Mod+Alt+ArrowUp',
    keywords: ['jump', 'prev', 'heading', 'tz', '跳转', '上一标题'],
  },
  {
    id: 'nextHeading',
    group: 'lines',
    labelZh: '跳至下一章节标题',
    labelEn: 'Jump to Next Heading',
    mac: 'Mod+Alt+ArrowDown',
    win: 'Mod+Alt+ArrowDown',
    keywords: ['jump', 'next', 'heading', 'tz', '跳转', '下一标题'],
  },

  // 视图与工作区（Typora View 菜单 + Anchor 工作区专属）
  {
    id: 'saveDoc',
    group: 'views',
    labelZh: '手动保存当前文档',
    labelEn: 'Save Document',
    mac: 'Mod+S',
    win: 'Mod+S',
    keywords: ['save', 'bc', 'baocun', '保存'],
  },
  {
    id: 'toggleSource',
    group: 'views',
    labelZh: '源代码模式（可视化 ⇄ 源码）',
    labelEn: 'Source Code Mode',
    mac: 'Mod+/',
    win: 'Mod+/',
    keywords: ['source', 'markdown', 'ym', 'yuanma', '源码'],
  },
  {
    id: 'toggleSidebar',
    group: 'views',
    labelZh: '显示 / 隐藏左侧目录树',
    labelEn: 'Toggle Sidebar',
    mac: 'Mod+Shift+L',
    win: 'Mod+Shift+L',
    keywords: ['sidebar', 'tree', 'ml', '目录树', '侧栏'],
  },
  {
    id: 'toggleFocusMode',
    group: 'views',
    labelZh: '专注模式（段落聚光）',
    labelEn: 'Focus Mode',
    mac: 'F8',
    win: 'F8',
    keywords: ['focus', 'dim', 'f8', 'zz', '专注'],
  },
  {
    id: 'toggleTypewriter',
    group: 'views',
    labelZh: '打字机模式',
    labelEn: 'Typewriter Mode',
    mac: 'F9',
    win: 'F9',
    keywords: ['typewriter', 'center', 'f9', 'dzj', '打字机'],
  },
  {
    id: 'toggleViewEdit',
    group: 'views',
    labelZh: '切换查看 ⇄ 编辑模式',
    labelEn: 'Toggle View / Edit Mode',
    mac: 'Mod+Shift+E',
    win: 'Mod+Shift+E',
    keywords: ['view', 'edit', 'ck', 'bj', '查看', '编辑'],
  },
  {
    id: 'togglePreview',
    group: 'views',
    labelZh: '开关双栏实时预览',
    labelEn: 'Toggle Split Live Preview',
    mac: 'Mod+Alt+P',
    win: 'Mod+Alt+P',
    keywords: ['preview', 'split', 'yl', 'yulan', '预览', '分屏'],
  },
  {
    id: 'toggleCompare',
    group: 'views',
    labelZh: '开关右侧双文档对照',
    labelEn: 'Toggle Side-by-Side Compare',
    mac: 'Mod+Shift+\\',
    win: 'Mod+Shift+\\',
    keywords: ['compare', 'secondary', 'dz', 'duizhao', '双文档', '对照'],
  },
  {
    id: 'findDoc',
    group: 'views',
    labelZh: '文内查找',
    labelEn: 'Find',
    mac: 'Mod+F',
    win: 'Mod+F',
    keywords: ['find', 'cz', '查找'],
  },
  {
    id: 'replaceDoc',
    group: 'views',
    labelZh: '文内查找与替换',
    labelEn: 'Find & Replace',
    mac: 'Mod+Alt+F',
    win: 'Mod+H',
    keywords: ['replace', 'find', 'th', '替换'],
  },
  {
    id: 'searchAllDocs',
    group: 'views',
    labelZh: '全库文档全文搜索',
    labelEn: 'Search All Documents',
    mac: 'Mod+Shift+F',
    win: 'Mod+Shift+F',
    keywords: ['search', 'global', 'ss', '全文搜索'],
  },
  {
    id: 'docCommands',
    group: 'views',
    labelZh: '知识库命令面板',
    labelEn: 'Knowledge Command Palette',
    mac: 'Mod+Shift+P',
    win: 'Mod+Shift+P',
    keywords: ['command', 'palette', 'ml', '命令面板'],
  },
  {
    id: 'shortcutsHelp',
    group: 'views',
    labelZh: '打开快捷键速查表',
    labelEn: 'Keyboard Shortcuts Reference',
    mac: 'Mod+Shift+?',
    win: 'Mod+Shift+?',
    keywords: ['shortcut', 'help', 'key', 'kjj', '快捷键', '帮助'],
  },
  {
    id: 'closeTab',
    group: 'views',
    labelZh: '关闭当前标签',
    labelEn: 'Close Tab',
    mac: 'Mod+W',
    win: 'Mod+W',
    keywords: ['tab', 'close', 'bq', '标签'],
  },
  {
    id: 'reopenTab',
    group: 'views',
    labelZh: '撤销关闭标签',
    labelEn: 'Reopen Closed Tab',
    mac: 'Mod+Shift+T',
    win: 'Mod+Shift+T',
    keywords: ['tab', 'reopen', 'bq', '标签'],
  },
  {
    id: 'historyNav',
    group: 'views',
    labelZh: '浏览历史后退 / 前进',
    labelEn: 'Navigate Back / Forward',
    mac: 'Mod+[ / ]',
    win: 'Mod+[ / ]',
    keywords: ['history', 'back', 'forward', 'ls', '后退', '前进'],
  },
  {
    id: 'openFile',
    group: 'views',
    labelZh: '打开本地文档',
    labelEn: 'Open Local Document',
    mac: 'Mod+O',
    win: 'Mod+O',
    keywords: ['open', 'file', 'doc', 'markdown', 'dk', 'wd', '打开', '文档'],
  },
  {
    id: 'openFolder',
    group: 'views',
    labelZh: '打开本地文件夹',
    labelEn: 'Open Local Folder',
    mac: 'Mod+Shift+O',
    win: 'Mod+Shift+O',
    keywords: ['open', 'folder', 'dir', 'dk', 'wjj', '打开', '文件夹', '目录'],
  },
];

const SHORTCUT_MAP = new Map<string, DocShortcutItem>(
  DOC_SHORTCUT_CATALOG.map((item) => [item.id, item]),
);

/** 判断当前运行平台是否为 macOS / Apple 系统 */
export function isMacShortcutPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
}

/** 读取单条快捷键在当前运行平台上的原生描述符 */
export function getPlatformShortcutCombo(
  item: DocShortcutItem,
  isMac = isMacShortcutPlatform(),
): string {
  return isMac ? item.mac : item.win;
}

/** 将抽象快捷键描述符（如 `Mod+Alt+O`、`Ctrl+Shift+\``）格式化为当前平台的展示文本 */
export function formatShortcutLabel(combo: string, isMac = isMacShortcutPlatform()): string {
  const parts = combo.split('+');
  if (isMac) {
    return parts
      .map((part) => {
        if (part === 'Mod') return '⌘';
        if (part === 'Shift') return '⇧';
        if (part === 'Alt') return '⌥';
        if (part === 'Ctrl') return '⌃';
        if (part === 'Enter') return '↵';
        if (part === 'Backspace') return '⌫';
        if (part === 'ArrowUp') return '↑';
        if (part === 'ArrowDown') return '↓';
        if (part === 'ArrowLeft') return '←';
        if (part === 'ArrowRight') return '→';
        return part;
      })
      .join('');
  }
  return parts
    .map((part) => {
      if (part === 'Mod') return 'Ctrl';
      if (part === 'ArrowUp') return '↑';
      if (part === 'ArrowDown') return '↓';
      if (part === 'ArrowLeft') return '←';
      if (part === 'ArrowRight') return '→';
      return part;
    })
    .join('+');
}

/** 按动作编号获取当前平台格式化后的原生快捷键文本（无绑定时返回空字符串） */
export function getShortcutHint(actionId: string, isMac = isMacShortcutPlatform()): string {
  const item = SHORTCUT_MAP.get(actionId);
  if (!item) return '';
  return formatShortcutLabel(getPlatformShortcutCombo(item, isMac), isMac);
}

/** 为按钮标题附加平台快捷键提示（如 `加粗 (⌘B)`）；无绑定时仅返回原标签 */
export function withShortcutTitle(label: string, actionId: string): string {
  const hint = getShortcutHint(actionId);
  if (!hint) return label;
  return `${label} (${hint})`;
}

/**
 * 提取事件对应的规范物理键码（优先使用 `event.code` 免疫中文输入法标点变换，
 * 仅在合成事件缺失 `code` 时回退到 `event.key` 映射）。
 */
export function normalizePhysicalCode(event: KeyboardEvent): string {
  if (event.code) return event.code;
  const k = event.key;
  if (!k) return '';
  if (k.length === 1) {
    const upper = k.toUpperCase();
    if (upper >= 'A' && upper <= 'Z') return `Key${upper}`;
    if (k >= '0' && k <= '9') return `Digit${k}`;
    if (k === '`') return 'Backquote';
    if (k === '=') return 'Equal';
    if (k === '-') return 'Minus';
    if (k === '.') return 'Period';
    if (k === ',') return 'Comma';
    if (k === '/') return 'Slash';
    if (k === '\\') return 'Backslash';
    if (k === '[') return 'BracketLeft';
    if (k === ']') return 'BracketRight';
  }
  return k;
}

/** 判断事件是否按下当前平台的主修饰键（macOS 为 Meta，其他平台为 Ctrl） */
export function isModPressed(event: KeyboardEvent, isMac = isMacShortcutPlatform()): boolean {
  if (isMac) {
    return event.metaKey && !event.ctrlKey;
  }
  return event.ctrlKey && !event.metaKey;
}

/**
 * 严格按 Typora 原生默认键位将键盘事件解析为统一的编辑器动作标识
 * （区分 macOS 与 Windows 原生键位，零非 Typora 次选残留，基于物理键码免疫中文输入法）。
 */
export function resolveDocEditorShortcut(
  event: KeyboardEvent,
  isMac = isMacShortcutPlatform(),
): DocEditorShortcutAction | null {
  if (isImeComposing(event)) return null;
  const code = normalizePhysicalCode(event);
  if (!code) return null;

  const alt = event.altKey;
  const shift = event.shiftKey;

  // 纯 Alt + 上下方向键：上下移动顶层块/行
  if (!event.metaKey && !event.ctrlKey && !shift && alt) {
    if (code === 'ArrowUp') return 'moveBlockUp';
    if (code === 'ArrowDown') return 'moveBlockDown';
    return null;
  }

  // macOS 专属 Ctrl 组合（严格对齐 Typora macOS 原生菜单）
  if (isMac) {
    // ⌃⇧`：删除线
    if (event.ctrlKey && !event.metaKey && shift && !alt && code === 'Backquote') {
      return 'strike';
    }
    // ⌃⌘I：插入图片
    if (event.metaKey && event.ctrlKey && !shift && !alt && code === 'KeyI') {
      return 'image';
    }
  } else {
    // Windows / Linux：Alt+Shift+5 删除线（Typora 原生）
    if (!event.ctrlKey && !event.metaKey && alt && shift && code === 'Digit5') {
      return 'strike';
    }
  }

  const mod = isModPressed(event, isMac);
  if (!mod) return null;

  // Mod + 单键（双平台共享 Typora 原生键）
  if (!shift && !alt) {
    if (code === 'KeyB') return 'bold';
    if (code === 'KeyI') return 'italic';
    if (code === 'KeyU') return 'underline';
    if (code === 'KeyK') return 'link';
    if (code === 'Backslash') return 'clearFormat';
    if (code === 'Digit0') return 'paragraph';
    if (code === 'Digit1') return 'heading1';
    if (code === 'Digit2') return 'heading2';
    if (code === 'Digit3') return 'heading3';
    if (code === 'Digit4') return 'heading4';
    if (code === 'Digit5') return 'heading5';
    if (code === 'Digit6') return 'heading6';
    if (code === 'Equal') return 'headingPromote';
    if (code === 'Minus') return 'headingDemote';
    if (code === 'Enter') return 'toggleTaskCheck';
    if (!isMac && code === 'KeyT') return 'table';
    return null;
  }

  // Mod + Shift + 键
  if (shift && !alt) {
    if (code === 'Backquote') return 'code';
    if (code === 'KeyD') return 'duplicateBlock';
    if (code === 'Backspace') return 'deleteBlock';
    if (!isMac) {
      if (code === 'BracketLeft') return 'orderedList';
      if (code === 'BracketRight') return 'bulletList';
      if (code === 'KeyQ') return 'blockquote';
      if (code === 'KeyK') return 'codeBlock';
      if (code === 'KeyM') return 'mathBlock';
      if (code === 'KeyI') return 'image';
    }
    return null;
  }

  // Mod + Alt + 键
  if (alt && !shift) {
    if (code === 'ArrowUp') return 'prevHeading';
    if (code === 'ArrowDown') return 'nextHeading';
    if (code === 'KeyX') return 'taskList';
    if (isMac) {
      if (code === 'KeyO') return 'orderedList';
      if (code === 'KeyU') return 'bulletList';
      if (code === 'KeyQ') return 'blockquote';
      if (code === 'KeyC') return 'codeBlock';
      if (code === 'KeyB') return 'mathBlock';
      if (code === 'KeyT') return 'table';
    }
    return null;
  }

  return null;
}

/**
 * 识别 TipTap / StarterKit 内置但非 Typora 原生键位的残留组合，
 * 供所见即所得与轻量编辑器在捕获阶段显式阻断，确保 100% 严格仅响应 Typora 原生键位。
 */
export function isBlockedNonTyporaEditorShortcut(
  event: KeyboardEvent,
  isMac = isMacShortcutPlatform(),
): boolean {
  if (isImeComposing(event)) return false;
  const mod = isModPressed(event, isMac);
  if (!mod) return false;
  const code = normalizePhysicalCode(event);
  if (!code) return false;

  if (!event.shiftKey && !event.altKey) {
    return code === 'KeyE' || code === 'Backquote' || code === 'Period' || code === 'Comma';
  }
  if (event.shiftKey && !event.altKey) {
    if (
      code === 'KeyX' ||
      code === 'KeyS' ||
      code === 'KeyH' ||
      code === 'KeyB' ||
      code === 'KeyC' ||
      code === 'Digit0' ||
      code === 'Digit7' ||
      code === 'Digit8' ||
      code === 'Digit9'
    ) {
      return true;
    }
    if (isMac && (code === 'KeyQ' || code === 'KeyM' || code === 'KeyK')) {
      return true;
    }
    return false;
  }
  if (event.altKey && !event.shiftKey) {
    if (
      code === 'Digit0' ||
      code === 'Digit1' ||
      code === 'Digit2' ||
      code === 'Digit3' ||
      code === 'Digit4' ||
      code === 'Digit5' ||
      code === 'Digit6' ||
      code === 'Minus'
    ) {
      return true;
    }
    if (!isMac && (code === 'KeyO' || code === 'KeyU' || code === 'KeyC')) {
      return true;
    }
    return false;
  }
  return false;
}
