import { shiftDate, todayStr } from '@/domain/date';
import type { DocEntry, DocFileContent, DocSearchHit } from '@/domain/docs';
import { getBaseName, normalizeDocRelPath } from '@/domain/docs';
import { parseVirtualDocPath, toVirtualDocPath, type DocRootInfo } from '@/domain/docRoots';
import { getDemoQueryParams } from '@/services/demoMode';
import type {
  AppConfig,
  Lang,
  MobileServerStatus,
  WorkspaceData,
  WorkspaceLoadResult,
} from '@/domain/types';

export interface DemoDocsStore {
  folders: Record<string, number>;
  files: Record<string, { content: string; updatedAt: number }>;
}

function buildDemoWorkspace(lang: Lang): WorkspaceData {
  const today = todayStr();
  const now = Date.now();
  const hour = 3600 * 1000;
  const day = 24 * hour;
  const zh = lang === 'zh';

  const projects = [
    { id: 'proj_core', name: zh ? '内核架构' : 'Core Engine', color: 'blue' as const, createdAt: now - 14 * day, updatedAt: now - day },
    { id: 'proj_docs', name: zh ? '知识沉淀' : 'Knowledge Docs', color: 'teal' as const, createdAt: now - 12 * day, updatedAt: now - day },
    { id: 'proj_release', name: zh ? '双端发版' : 'Release Pipeline', color: 'orange' as const, createdAt: now - 10 * day, updatedAt: now - day },
    { id: 'proj_design', name: zh ? '界面体验' : 'UI & Themes', color: 'indigo' as const, createdAt: now - 8 * day, updatedAt: now - day },
  ];

  const tasks = [
    {
      id: 'demo_t1',
      title: zh ? '评审 Q4 同步协议边界与冲突自愈用例' : 'Audit Q4 Git LWW sync edge cases',
      note: zh
        ? '评审 Q4 同步协议边界与冲突自愈用例\n\n- [x] 验证 macOS 与 Windows 双端离线分片合并\n- [x] 核对 30 天软删除墓碑防复活规则\n- [ ] 补充断网重连提示文案与重试策略'
        : 'Audit Q4 Git LWW sync edge cases\n\n- [x] Verify macOS & Windows offline shard merge\n- [x] Confirm 30-day soft-delete tombstone rules\n- [ ] Polish reconnect retry copy',
      prio: 1 as const,
      status: 'doing' as const,
      startDate: today,
      due: shiftDate(today, 1),
      startTime: '10:00',
      endTime: '11:30',
      order: 100,
      done: false,
      doneAt: null,
      projectId: 'proj_core',
      rolls: 0,
      carriedDate: null,
      attachments: [
        {
          id: 'att_1',
          kind: 'link' as const,
          name: 'Anchor GitHub Repository',
          url: 'https://github.com/779235394/anchor',
          createdAt: now - 3 * hour,
        },
      ],
      createdAt: now - 2 * day,
      updatedAt: now - hour,
    },
    {
      id: 'demo_t2',
      title: zh ? '打磨知识库 A4 矢量 PDF 导出分页与代码块折行' : 'Refine A4 vector PDF pagination & code wrap',
      note: zh
        ? '打磨知识库 A4 矢量 PDF 导出分页与代码块折行\n\n- [x] 对齐 macOS NSPrintOperation 与 Windows WebView2 边距\n- [ ] 检查超长表格跨页表头重复显示'
        : 'Refine A4 vector PDF pagination & code wrap\n\n- [x] Align macOS NSPrintOperation & WebView2 margins\n- [ ] Check long table page break protection',
      prio: 2 as const,
      status: 'todo' as const,
      startDate: today,
      due: shiftDate(today, 2),
      startTime: '14:30',
      endTime: '16:00',
      order: 200,
      done: false,
      doneAt: null,
      projectId: 'proj_docs',
      rolls: 0,
      carriedDate: null,
      attachments: [],
      createdAt: now - 2 * day,
      updatedAt: now - 2 * hour,
    },
    {
      id: 'demo_t3',
      title: zh ? '校验 macOS Universal 与 Windows NSIS 签名包' : 'Verify signed macOS Universal & Windows NSIS builds',
      note: zh
        ? '校验 macOS Universal 与 Windows NSIS 签名包\n\n确认 `latest.json` 公钥验签通过，应用内进度条下载并原地重启无异常。'
        : 'Verify signed macOS Universal & Windows NSIS builds\n\nVerify `latest.json` Ed25519 signature check and seamless relaunch.',
      prio: 1 as const,
      status: 'confirm' as const,
      startDate: shiftDate(today, -1),
      due: today,
      order: 100,
      done: false,
      doneAt: null,
      projectId: 'proj_release',
      rolls: 1,
      carriedDate: today,
      attachments: [],
      createdAt: now - 3 * day,
      updatedAt: now - 30 * 60 * 1000,
    },
    {
      id: 'demo_t4',
      title: zh ? '整理用户访谈记录并沉淀至知识库专题' : 'Consolidate user notes into Knowledge Base guide',
      note: zh
        ? '整理用户访谈记录并沉淀至知识库专题\n\n多选本周灵感卡片一键合并，保留便携相对路径图片。'
        : 'Consolidate user notes into Knowledge Base guide\n\nBatch-merge weekly notes with portable relative image paths.',
      prio: 3 as const,
      status: 'todo' as const,
      due: shiftDate(today, 3),
      order: 300,
      done: false,
      doneAt: null,
      projectId: 'proj_docs',
      rolls: 0,
      carriedDate: null,
      attachments: [],
      createdAt: now - day,
      updatedAt: now - 4 * hour,
    },
    {
      id: 'demo_t5',
      title: zh ? '完善深浅双模式与多种主题配色联动' : 'Refine dark & light modes and multi-theme sync',
      note: zh
        ? '完善深浅双模式与多种主题配色联动\n\n- [x] 深色与浅色双模式高对比细节精修\n- [x] 多套主题配色全端联动与右侧常驻详情面板'
        : 'Refine dark & light modes and multi-theme sync\n\n- [x] High-contrast dark & light mode polish\n- [x] Multi-theme palette sync & persistent inspector',
      prio: 2 as const,
      status: 'done' as const,
      startDate: shiftDate(today, -3),
      due: shiftDate(today, -1),
      order: 100,
      done: true,
      doneAt: now - 5 * hour,
      projectId: 'proj_design',
      rolls: 0,
      carriedDate: null,
      attachments: [],
      createdAt: now - 5 * day,
      updatedAt: now - 5 * hour,
    },
    {
      id: 'demo_t6',
      title: zh ? '完成移动端 5-Tab 扫码协作实时 SSE 联调' : 'Ship QR Mobile Companion 5-Tab live SSE sync',
      note: zh
        ? '完成移动端 5-Tab 扫码协作实时 SSE 联调\n\n手机 4G/5G 扫码一次性配对，待办勾选毫秒同步回桌面托盘。'
        : 'Ship QR Mobile Companion 5-Tab live SSE sync\n\nOne-time QR pairing over encrypted tunnel with live desktop tray updates.',
      prio: 1 as const,
      status: 'done' as const,
      due: today,
      order: 200,
      done: true,
      doneAt: now - 2 * hour,
      projectId: 'proj_core',
      rolls: 0,
      carriedDate: null,
      attachments: [],
      createdAt: now - 4 * day,
      updatedAt: now - 2 * hour,
    },
    {
      id: 'demo_t7',
      title: zh ? '设计下月复盘模板与年度里程碑排期' : 'Draft monthly review cadence & roadmap spans',
      note: zh
        ? '设计下月复盘模板与年度里程碑排期\n\n拖入日历格即可自动排期并生成跨天玻璃横条。'
        : 'Draft monthly review cadence & roadmap spans\n\nDrag directly onto the calendar to schedule.',
      prio: 3 as const,
      status: 'todo' as const,
      due: '',
      order: 400,
      done: false,
      doneAt: null,
      projectId: 'proj_design',
      rolls: 0,
      carriedDate: null,
      attachments: [],
      createdAt: now - 12 * hour,
      updatedAt: now - 12 * hour,
    },
  ];

  const notes = [
    {
      id: 'demo_n1',
      text: zh
        ? '核心体验打磨备忘：快捷悬浮小窗在 macOS 原生全屏下用 `NonactivatingPanel` 呼出后不切 Space，顺手度直接拉满。\n- [x] 已验证中文输入法候选窗层级\n- [x] 支持自定义快捷键录制热更新'
        : 'Quick capture polish: macOS `NonactivatingPanel` floats cleanly over native fullscreen spaces without jumping desktops.\n- [x] Verified IME candidate window level\n- [x] Hot-reloads custom shortcut recordings',
      tags: zh ? ['交互细节', 'macOS'] : ['UX', 'macOS'],
      attachments: [],
      createdAt: now - 3 * hour,
      updatedAt: now - 3 * hour,
    },
    {
      id: 'demo_n2',
      text: zh
        ? '关于本地明文主权：所有数据以标准 JSON 分片与 `.md` 文件躺在个人目录里，既能用 Git 做跨机版本历史，也能随时让本地 AI Agent 直接分析周报。'
        : 'Plain-text ownership: sharded JSON and real `.md` files make Git diffs clean and let local AI tools inspect your workspace directly.',
      tags: zh ? ['架构原则', 'Local-First'] : ['Architecture', 'Local-First'],
      attachments: [],
      createdAt: now - day,
      updatedAt: now - day,
    },
    {
      id: 'demo_n3',
      text: zh
        ? '移动端扫码打开后无需安装 App，地铁上随时补一条灵感或拍白板插图，回到工位电脑上已经静默同步完毕。'
        : 'Zero-install mobile web: capture whiteboard photos on the commute and see them synced straight into your desktop workspace.',
      tags: zh ? ['移动端', '场景灵感'] : ['Mobile', 'Workflow'],
      attachments: [],
      createdAt: now - 2 * day,
      updatedAt: now - 2 * day,
    },
  ];

  const stickies = [
    {
      id: 'demo_s1',
      title: '',
      content: zh
        ? '15:30 评审要点\n- [x] 核对深浅双模式与多主题对比度\n- [ ] 确认多文件夹原地编辑与系统回收站提示'
        : '15:30 Review Points\n- [x] Verify dark/light modes & multi-theme contrast\n- [ ] Check multi-folder in-place editing & OS Trash safety',
      color: 'yellow' as const,
      pinned: true,
      autoOpen: true,
      createdAt: now - 6 * hour,
      updatedAt: now - hour,
    },
    {
      id: 'demo_s2',
      title: '',
      content: zh
        ? '快捷键备忘\n⌥ Space 全局呼出速记\n⌥⇧N 随时新建置顶便签\n⌘K Spotlight 全局瞬搜'
        : 'Shortcuts\n⌥ Space Global Quick Capture\n⌥⇧N New Pinned Sticky\n⌘K Spotlight Search',
      color: 'blue' as const,
      pinned: true,
      autoOpen: false,
      createdAt: now - day,
      updatedAt: now - 4 * hour,
    },
    {
      id: 'demo_s3',
      title: '',
      content: zh
        ? '本周重点推进目标\n1. 官网融合旧版互动体验与 v1.6.0 桌面端实景\n2. 验证多文件夹外部目录热刷新与 PDF 对照'
        : 'Weekly Focus\n1. Align official website with v1.6.0 desktop visuals\n2. Verify external folder hot-reload & PDF split view',
      color: 'green' as const,
      pinned: false,
      autoOpen: false,
      createdAt: now - 2 * day,
      updatedAt: now - day,
    },
    {
      id: 'demo_s4',
      title: '',
      content: zh
        ? '产品原则提醒\n克制通透、景深分层、发丝高光，不为花哨牺牲一毫秒输入手感。'
        : 'Design Principle\nRestrained translucency, crisp elevation layers, never trade input latency for ornament.',
      color: 'pink' as const,
      pinned: false,
      autoOpen: false,
      createdAt: now - 3 * day,
      updatedAt: now - 2 * day,
    },
  ];

  return {
    meta: {
      schemaVersion: 1,
      lastOpenDate: today,
      hasSample: false,
      lastExportAt: null,
    },
    tasks,
    projects,
    notes,
    stickies,
  };
}

function buildDemoDocs(lang: Lang): DemoDocsStore {
  const now = Date.now();
  const zh = lang === 'zh';

  if (!zh) {
    return {
      folders: {
        Guide: now - 3600_000,
        Engineering: now - 7200_000,
        Review: now - 10_800_000,
      },
      files: {
        'Guide/Workspace-Overview.md': {
          updatedAt: now - 1800_000,
          content: `# Anchor Workspace Overview (v1.6)

> [!TIP]
> Anchor v1.6 supports **dark and light modes with multiple theme palettes** across macOS and Windows, plus direct editing of any external local folder.

## Core Capabilities & Markdown Engine

- **Multi-Theme UI**: Switch effortlessly between dark/light modes and multiple theme palettes with native window vibrancy.
- **Four Peer Modes**: Instant switching across \`Read | Edit | Source | Split\` with live cursor synchronization.
- **Fullscreen Overlays**: Global hotkeys for quick capture (\`⌥ Space\`), clipboard history (\`⌥V\`), and OCR screenshot (\`⌥⇧A\`).

| Capability | Experience | Underlying File |
| :--- | :--- | :--- |
| Multi-Folder Editing | Open any local folder via \`⌘⇧O\` | Standard \`.md\` + \`.assets/\` |
| Math & Diagrams | Lazy KaTeX & Mermaid rendering | Plaintext syntax |
| Delete Safety | Unified OS Trash / Recycle Bin | Instant recovery |

\`\`\`ts
export async function saveDocument(file: string, content: string) {
  const formatted = formatMarkdown(content);
  await atomicWritePreserveLineEndings(file, formatted); // CRLF & BOM safe
}
\`\`\`

## Interactive Checklist (Try clicking)

- [x] Dark & light modes with multiple theme palettes
- [x] Open arbitrary local folders alongside workspace docs
- [x] Instant real-time theme sync across desktop & overlays
- [ ] Export crisp A4 vector PDF or 2x long image
`,
        },
        'Engineering/Local-First-Git-Sync.md': {
          updatedAt: now - 5400_000,
          content: `# Local-First Storage & Git LWW Sync

Every task, project, note, and sticky lives in plain UTF-8 JSON alongside real \`.md\` files.

\`\`\`json
{
  "storageMode": "git",
  "atomicWrite": "tmp -> sync_all -> rename",
  "conflictResolution": "record-level LWW + 30d tombstones"
}
\`\`\`

## Key Guarantees

- Zero cloud lock-in: bind any private Gitee, GitLab, GitHub, or self-hosted Git repo.
- Auto-push stays **off** by default so you keep full control.
`,
        },
        'Review/2026-W48-Summary.md': {
          updatedAt: now - 9000_000,
          content: `# Weekly Review · 2026-W48

## Highlights
- Completed multi-theme UI refresh across all 9 desktop views.
- Shipped QR mobile companion with encrypted tunnel and live SSE updates.
`,
        },
      },
    };
  }

  return {
    folders: {
      '产品指南': now - 3600_000,
      '工程架构': now - 7200_000,
      '复盘归档': now - 10_800_000,
    },
    files: {
      '产品指南/工作台核心能力一览.md': {
        updatedAt: now - 1800_000,
        content: `# Anchor 核心功能与多主题体验（v1.6）

> [!TIP]
> Anchor v1.6 在 macOS 与 Windows 上均支持**深浅双模式与多种主题配色**，并支持原地直开本机任意外部文件夹。

## 核心特性与本地知识库引擎

- **多主题自适应界面**：内置深色与浅色模式及多套主题配色，配合系统原生半透明材质与清晰层级。
- **四平级写作模式**：支持 \`阅读 | 编辑 | 源码 | 分屏\` 一键切换，分屏可实时联动滚动与预览。
- **跨全屏效率浮窗**：提供 \`⌥ Space\` 快捷速记、\`⌥V\` 顶部剪贴板与 \`⌥⇧A\` 窗口截图离线翻译。

| 核心能力 | 实际体验 | 底层文件 |
| :--- | :--- | :--- |
| 多文件夹直开 | \`⌘⇧O\` 原地打开任意外部目录 | 标准 \`.md\` + 同名 \`.assets/\` |
| 公式与图表 | 内置 KaTeX 公式与 Mermaid 矢量图 | 纯文本无损语法 |
| 安全防误删 | 统一移入系统废纸篓 / 回收站 | 随时可撤销找回 |

\`\`\`ts
export async function saveDocument(file: string, content: string) {
  const formatted = formatMarkdown(content);
  await atomicWritePreserveLineEndings(file, formatted); // 保留 CRLF 与 UTF-8 BOM
}
\`\`\`

## 阅读态交互验收（试试直接勾选）

- [x] 深色与浅色双模式及多套主题配色自由切换
- [x] 工作区与外部项目文件夹（如左侧 \`product-docs\`）并列原地编辑
- [x] 整站与桌面端沙箱实时联动预览
- [ ] 一键导出标准 A4 矢量 PDF、独立网页或双主题高清长图
`,
      },
      '工程架构/本地明文与Git自愈同步.md': {
        updatedAt: now - 5400_000,
        content: `# 本地明文存储与通用 Git 同步

所有个人数据均以标准 UTF-8 JSON 分片与原生 \`.md\` 文件落盘，零私有二进制黑盒。

\`\`\`json
{
  "storageMode": "local | git",
  "atomicWrite": "tmp -> sync_all -> rename",
  "conflictHealing": "记录级 LWW 合并 + 30 天墓碑保护"
}
\`\`\`

## 同步策略

- 支持任意私有 Git 仓库（Gitee / GitLab / GitHub / 自建 GitLab）。
- 凭据仅通过临时 \`GIT_ASKPASS\` 注入，永不写入仓库配置。
- \`gitAutoPush\` 默认关闭，保持本地优先的掌控感。
`,
      },
      '复盘归档/2026-W48-周复盘.md': {
        updatedAt: now - 9000_000,
        content: `# 2026-W48 个人复盘报告

## 本周核心交付
- 落地深浅双模式与多主题全端界面升级（9 大视图 + 移动端 5 Tab）。
- 打通手机 4G/5G 扫码直连与知识库阅读态勾选清单回写。
`,
      },
    },
  };
}

const DEMO_EXT_ROOT_ID = 'ext_product_docs';

/** 构建官网演示模式下的外部挂载文件夹文档集（展示 v1.6.0 多文件夹直开能力） */
function buildDemoExternalDocs(lang: Lang): DemoDocsStore {
  const now = Date.now();
  if (lang === 'en') {
    return {
      folders: {},
      files: {
        'release-plan-v2.md': {
          updatedAt: now - 1200_000,
          content: `# External Project Folder · release-plan-v2.md

> [!NOTE]
> This document lives in an **external local directory** (\`~/Projects/product-docs\`), edited in place without copying into your workspace or polluting Git sync.

## v1.6.0 Highlights
- Open any local folder (\`⌘⇧O\`) or single Markdown file (\`⌘O\`) via OS Open With or Dock drop.
- Automatic hot-reload when switching Git branches in your terminal.
- Pasted images archive into sibling \`release-plan-v2.assets/\` and migrate automatically on rename.
`,
        },
        'api-handbook.md': {
          updatedAt: now - 4800_000,
          content: `# API Handbook (External Repo)

- Preserves original \`CRLF\` / \`LF\` line endings and \`UTF-8 BOM\` byte-for-byte.
- Deleting any external note moves it safely to the OS Trash / Recycle Bin.
`,
        },
      },
    };
  }
  return {
    folders: {},
    files: {
      'release-plan-v2.md': {
        updatedAt: now - 1200_000,
        content: `# 外部项目目录 · release-plan-v2.md

> [!NOTE]
> 这篇文档直接位于本机外部目录（\`~/Projects/product-docs\`），无需拷贝导入，原地编辑且完全不污染工作区同步仓库。

## v1.6.0 多文件夹核心能力
- 通过 \`⌘⇧O\` / \`⌘O\`、系统右键「打开方式」或拖到程序坞图标直开本机文档与目录。
- 外部仓库切分支或修改文件时自动静默热刷新，完整保留原 \`CRLF\` 与 \`UTF-8 BOM\`。
- 粘贴图片按同名 \`release-plan-v2.assets/\` 规则相对归档，重命名文档时同步联动迁移。
`,
      },
      'api-handbook.md': {
        updatedAt: now - 4800_000,
        content: `# 外部仓库接口手册

- 自动隐藏不含文档的构建目录与杂项代码，目录树始终清爽。
- 删除任何文档或文件夹统一移入系统废纸篓 / 回收站，误删随时可找回。
`,
      },
    },
  };
}

// Pure in-memory session state for ?demo=1 (never touches user localStorage)
let memLang: Lang | null = null;
let memConfig: AppConfig | null = null;
let memWorkspace: WorkspaceData | null = null;
let memDocs: DemoDocsStore | null = null;
let memExtDocs: DemoDocsStore | null = null;

function ensureDemoState(defaultConfig: AppConfig): void {
  const initial = getDemoQueryParams();
  if (!memLang) memLang = initial.lang;
  if (!memConfig) {
    memConfig = {
      ...defaultConfig,
      theme: initial.theme,
      uiAccent: initial.uiAccent,
      uiSkin: initial.uiSkin,
      lang: initial.lang,
      localDataDir: '~/Documents/Anchor',
      dataDir: '~/Documents/Anchor',
    };
  }
  if (!memWorkspace) {
    memWorkspace = buildDemoWorkspace(memLang);
  }
  if (!memDocs) {
    memDocs = buildDemoDocs(memLang);
  }
  if (!memExtDocs) {
    memExtDocs = buildDemoExternalDocs(memLang);
  }
}

export function resetDemoLanguage(lang: Lang, defaultConfig: AppConfig): WorkspaceData {
  ensureDemoState(defaultConfig);
  memLang = lang;
  memWorkspace = buildDemoWorkspace(lang);
  memDocs = buildDemoDocs(lang);
  memExtDocs = buildDemoExternalDocs(lang);
  if (memConfig) {
    memConfig = { ...memConfig, lang };
  }
  return memWorkspace;
}

export function getDemoConfig(defaultConfig: AppConfig): AppConfig {
  ensureDemoState(defaultConfig);
  return { ...memConfig! };
}

export function saveDemoConfig(config: AppConfig): AppConfig {
  memConfig = { ...config };
  return { ...memConfig };
}

export function loadDemoWorkspace(defaultConfig: AppConfig): WorkspaceLoadResult {
  ensureDemoState(defaultConfig);
  return {
    data: memWorkspace!,
    isNewWorkspace: false,
    warnings: [],
  };
}

export function saveDemoWorkspace(data: WorkspaceData): void {
  memWorkspace = data;
}

export function getDemoFlagshipDocPath(lang: Lang): string {
  return lang === 'en' ? 'Guide/Workspace-Overview.md' : '产品指南/工作台核心能力一览.md';
}

/** 返回官网体验沙箱中的演示外部挂载根目录列表 */
export function demoListDocRoots(defaultConfig: AppConfig): DocRootInfo[] {
  ensureDemoState(defaultConfig);
  return [
    {
      id: DEMO_EXT_ROOT_ID,
      name: 'product-docs',
      path: '~/Projects/product-docs',
      kind: 'folder',
      addedAt: Date.now() - 86_400_000,
      available: true,
    },
  ];
}

export function demoDocsList(defaultConfig: AppConfig, rootId?: string | null): DocEntry[] {
  ensureDemoState(defaultConfig);
  if (rootId && rootId !== DEMO_EXT_ROOT_ID) return [];
  const store = rootId === DEMO_EXT_ROOT_ID ? memExtDocs! : memDocs!;
  const entries: DocEntry[] = [];
  for (const [relPath, updatedAt] of Object.entries(store.folders)) {
    const outPath = rootId ? toVirtualDocPath(rootId, relPath) : relPath;
    entries.push({ relPath: outPath, name: getBaseName(relPath), isDir: true, updatedAt, size: 0 });
  }
  for (const [relPath, file] of Object.entries(store.files)) {
    const outPath = rootId ? toVirtualDocPath(rootId, relPath) : relPath;
    entries.push({
      relPath: outPath,
      name: getBaseName(relPath),
      isDir: false,
      updatedAt: file.updatedAt,
      size: file.content.length,
    });
  }
  return entries;
}

export function demoDocsRead(virtualPath: string, defaultConfig: AppConfig): DocFileContent {
  ensureDemoState(defaultConfig);
  const parsed = parseVirtualDocPath(virtualPath);
  const store = parsed.rootId === DEMO_EXT_ROOT_ID ? memExtDocs! : memDocs!;
  const norm = normalizeDocRelPath(parsed.relPath);
  const file = store.files[norm];
  if (!file) throw new Error(`Document not found: ${virtualPath}`);
  return {
    relPath: toVirtualDocPath(parsed.rootId, norm),
    content: file.content,
    updatedAt: file.updatedAt,
  };
}

export function demoDocsWrite(
  virtualPath: string,
  content: string,
  defaultConfig: AppConfig,
): DocFileContent {
  ensureDemoState(defaultConfig);
  const parsed = parseVirtualDocPath(virtualPath);
  const store = parsed.rootId === DEMO_EXT_ROOT_ID ? memExtDocs! : memDocs!;
  const norm = normalizeDocRelPath(parsed.relPath);
  const now = Date.now();
  const parts = norm.split('/');
  for (let i = 1; i < parts.length; i += 1) {
    const dir = parts.slice(0, i).join('/');
    if (!store.folders[dir]) store.folders[dir] = now;
  }
  store.files[norm] = { content, updatedAt: now };
  return {
    relPath: toVirtualDocPath(parsed.rootId, norm),
    content,
    updatedAt: now,
  };
}

export function demoDocsCreateFolder(virtualPath: string, defaultConfig: AppConfig): DocEntry {
  ensureDemoState(defaultConfig);
  const parsed = parseVirtualDocPath(virtualPath);
  const store = parsed.rootId === DEMO_EXT_ROOT_ID ? memExtDocs! : memDocs!;
  const norm = normalizeDocRelPath(parsed.relPath);
  const now = Date.now();
  store.folders[norm] = now;
  return {
    relPath: toVirtualDocPath(parsed.rootId, norm),
    name: getBaseName(norm),
    isDir: true,
    updatedAt: now,
    size: 0,
  };
}

/** 在官网内存沙盒中重命名或移动文档与文件夹，支持工作区与虚拟外部目录且严禁跨目录移动 */
export function demoDocsRename(
  oldVirtualPath: string,
  newVirtualPath: string,
  defaultConfig: AppConfig,
): string {
  ensureDemoState(defaultConfig);
  const oldParsed = parseVirtualDocPath(oldVirtualPath);
  const newParsed = parseVirtualDocPath(newVirtualPath);
  if (oldParsed.rootId !== newParsed.rootId) {
    throw new Error('不同文件夹之间暂不支持移动');
  }
  const store = oldParsed.rootId === DEMO_EXT_ROOT_ID ? memExtDocs! : memDocs!;
  const oldNorm = normalizeDocRelPath(oldParsed.relPath);
  const newNorm = normalizeDocRelPath(newParsed.relPath);

  if (store.files[oldNorm]) {
    if (store.files[newNorm] && oldNorm !== newNorm) {
      throw new Error(`目标文档已存在：${newNorm}`);
    }
    store.files[newNorm] = store.files[oldNorm];
    if (oldNorm !== newNorm) delete store.files[oldNorm];
  } else if (store.folders[oldNorm]) {
    if (newNorm.startsWith(`${oldNorm}/`)) {
      throw new Error('不能将文件夹移动到自身目录内');
    }
    const prefix = `${oldNorm}/`;
    const nextFolders: Record<string, number> = {};
    for (const [k, v] of Object.entries(store.folders)) {
      if (k === oldNorm) nextFolders[newNorm] = v;
      else if (k.startsWith(prefix)) nextFolders[`${newNorm}/${k.slice(prefix.length)}`] = v;
      else nextFolders[k] = v;
    }
    const nextFiles: Record<string, { content: string; updatedAt: number }> = {};
    for (const [k, v] of Object.entries(store.files)) {
      if (k.startsWith(prefix)) nextFiles[`${newNorm}/${k.slice(prefix.length)}`] = v;
      else nextFiles[k] = v;
    }
    store.folders = nextFolders;
    store.files = nextFiles;
  }
  return toVirtualDocPath(oldParsed.rootId, newNorm);
}

/** 在官网内存沙盒中删除指定文档或文件夹（不触碰浏览器 localStorage） */
export function demoDocsDelete(virtualPath: string, defaultConfig: AppConfig): void {
  ensureDemoState(defaultConfig);
  const parsed = parseVirtualDocPath(virtualPath);
  const store = parsed.rootId === DEMO_EXT_ROOT_ID ? memExtDocs! : memDocs!;
  const norm = normalizeDocRelPath(parsed.relPath);
  const prefix = `${norm}/`;
  delete store.files[norm];
  delete store.folders[norm];
  for (const k of Object.keys(store.files)) {
    if (k.startsWith(prefix)) delete store.files[k];
  }
  for (const k of Object.keys(store.folders)) {
    if (k.startsWith(prefix)) delete store.folders[k];
  }
}

export function demoDocsSearch(
  query: string,
  defaultConfig: AppConfig,
  rootId?: string | null,
): DocSearchHit[] {
  ensureDemoState(defaultConfig);
  const q = query.trim().toLowerCase();
  if (!q) return [];
  if (rootId && rootId !== DEMO_EXT_ROOT_ID) return [];
  const store = rootId === DEMO_EXT_ROOT_ID ? memExtDocs! : memDocs!;
  const hits: DocSearchHit[] = [];
  for (const [relPath, file] of Object.entries(store.files)) {
    const name = getBaseName(relPath);
    if (
      relPath.toLowerCase().includes(q) ||
      name.toLowerCase().includes(q) ||
      file.content.toLowerCase().includes(q)
    ) {
      const snippet =
        file.content
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find((l) => l.toLowerCase().includes(q)) || '';
      hits.push({
        relPath: toVirtualDocPath(rootId, relPath),
        name,
        snippet: snippet.slice(0, 100),
        updatedAt: file.updatedAt,
      });
    }
  }
  return hits;
}

export function getDemoMobileServerStatus(): MobileServerStatus {
  const now = Date.now();
  return {
    running: true,
    port: 21890,
    baseUrl: 'https://anchor-demo.trycloudflare.com',
    pairUrl: 'https://779235394.github.io/anchor/',
    pairExpiresAt: now + 5 * 60 * 1000,
    pairConsumed: false,
    tunnel: {
      state: 'connected',
      publicUrl: 'https://anchor-demo.trycloudflare.com',
      error: null,
      binaryPath: 'embedded/cloudflared',
    },
    sessions: [
      {
        id: 'sess_demo_1',
        deviceName: 'iPhone 16 Pro · Safari',
        clientIp: '100.64.0.12',
        pairedAt: now - 14 * 60 * 1000,
        lastSeenAt: now - 8000,
      },
    ],
    autoStopMinutes: 120,
    lastActivityAt: now - 8000,
  };
}
