import { shiftDate, todayStr } from '@/domain/date';
import type { DocEntry, DocFileContent, DocSearchHit } from '@/domain/docs';
import { getBaseName, normalizeDocRelPath } from '@/domain/docs';
import { parseVirtualDocPath, toVirtualDocPath, type DocRootInfo } from '@/domain/docRoots';
import { getDemoQueryParams } from '@/services/demoMode';
import type {
  AppConfig,
  Lang,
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
        ? '评审 Q4 同步协议边界与冲突自愈用例\n\n- [x] 验证 macOS 与 Windows 双端离线分片合并\n- [x] 核对 3 天软删除墓碑防复活规则\n- [ ] 补充断网重连提示文案与重试策略'
        : 'Audit Q4 Git LWW sync edge cases\n\n- [x] Verify macOS & Windows offline shard merge\n- [x] Confirm 3-day soft-delete tombstone rules\n- [ ] Polish reconnect retry copy',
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
      title: zh ? '打磨水波弧形窄轨侧栏与左下角 11 套诗境速切' : 'Polish wave-rail dock & bottom-left 11-theme switcher',
      note: zh
        ? '打磨水波弧形窄轨侧栏与左下角 11 套诗境速切\n\n- [x] 常驻水波凹湾窄轨、同心圆形浮岛与波浪展字联动\n- [x] 左下角全局主题快捷切换浮层与七大分类可搜索设置中心'
        : 'Polish wave-rail dock & bottom-left 11-theme switcher\n\n- [x] Sculpted wave-rail dock, concentric active island & wave hover labels\n- [x] Bottom-left 11-theme quick switcher & 7-section searchable Settings center',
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
      title: zh ? '打通本地智能体 MCP 中枢与会话级计划文档沉淀' : 'Ship Local MCP Agent Hub & session-scoped plan archiving',
      note: zh
        ? '打通本地智能体 MCP 中枢与会话级计划文档沉淀\n\n仅绑定本机回环地址，一句话沉淀计划并实时刷新桌面端视图。'
        : 'Ship Local MCP Agent Hub & session-scoped plan archiving\n\nLoopback-only MCP endpoint with instant live desktop workspace updates.',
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
        ? '知识库直接挂载外部项目目录（`⌘⇧O`）后，代码仓里的设计文档可以和个人待办排期放在同一个桌面工作台里对照推进，删除还有系统回收站兜底。'
        : 'Mounting external project folders (`⌘⇧O`) keeps repo design docs right next to daily tasks and schedules, backed by OS Trash safety.',
      tags: zh ? ['知识库', '外部目录'] : ['Knowledge Base', 'Workflow'],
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
        ? '本周重点推进目标\n1. 验收 v1.8.5 知识库动态小锚手空白页与极简最近编辑卡片\n2. 体验水波窄轨侧栏、7 栏可搜索设置中心与知识星球图谱'
        : 'Weekly Focus\n1. Verify v1.8.5 interactive knowledge-base mascot & streamlined Recent list\n2. Explore wave-rail sidebar, 7-tab Settings & Knowledge Planet graph',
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
          content: `# Anchor Workspace Overview (v1.8.5)

> [!TIP]
> Anchor v1.8.5 pairs **11 classical poetic global themes** (switchable anytime from the bottom-left dock), a **sculpted wave-rail sidebar**, an **interactive animated knowledge-base mascot**, a **7-section searchable Settings center**, and a **local MCP Agent Hub** across macOS and Windows.

## Core Capabilities & Markdown Engine

- **11 Poetic Themes & Wave-Rail Dock**: Switch themes globally from the bottom-left popover; the compact wave-rail sidebar keeps a concentric active island and wave-magnified hover labels.
- **Four Peer Modes & Knowledge Planet**: Instant switching across \`Read | Edit | Source | Split\` plus the embedded 3D multi-galaxy Knowledge Planet link graph.
- **Fullscreen Overlays**: Global hotkeys for quick capture (\`⌥ Space\`), clipboard history (\`⌥V\`), and OCR screenshot (\`⌥⇧A\`, double-click empty area to confirm even after annotating).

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

- [x] 11 classical poetic global themes & bottom-left quick switcher
- [x] Open arbitrary local folders alongside workspace docs
- [x] Redesigned 7-section searchable Settings & Data center
- [ ] Export crisp A4 vector PDF or desktop high-res PNG

## Related Notes (Try Knowledge Planet)

- [[Engineering/Local-First-Git-Sync]]
- [[Review/2026-W48-Summary]]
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
  "conflictResolution": "record-level LWW + 3d tombstones"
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
- Completed multi-theme UI refresh across all 9 desktop views and 5 floating overlays.
- Connected local MCP Agent Hub with multi-folder in-place Markdown editing.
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
        content: `# Anchor 核心功能与诗境工作台体验（v1.8.5）

> [!TIP]
> Anchor v1.8.5 在 macOS 与 Windows 上内置**十一套古典诗意全局主题（左侧栏左下角随时速切）**、全新**水波弧形窄轨导航**、**知识库动态交互小锚手空白页**、**顶栏七大分类可搜索设置中心**与**本地智能体（MCP）中枢**，专注纯粹桌面端深度工作。

## 核心特性与本地知识库引擎

- **水波窄轨与十一套诗意主题**：常驻轻巧水波弧形窄轨搭配同心圆形浮岛与悬停波浪展字，左下角随时一键切换全工作台主题。
- **四平级写作模式与知识星球**：支持 \`阅读 | 编辑 | 源码 | 分屏\` 无缝整面纸面画布，内嵌立体多星系「知识星球」引用图谱。
- **跨全屏效率浮窗**：提供 \`⌥ Space\` 快捷速记、\`⌥V\` 顶部剪贴板与 \`⌥⇧A\` 窗口截图（支持标注后空白处双击直接确认及离线原位翻译）。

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

- [x] 十一套古典诗意全局主题与左下角快捷切换面板
- [x] 工作区与外部项目文件夹（如左侧 \`product-docs\`）上下双分区原地编辑
- [x] 顶栏七大分类「设置与数据」控制中心与跨板块实时检索
- [ ] 一键导出标准 A4 矢量 PDF、独立网页或桌面宽版高清长图

## 关联文档（点顶部「星球」体验关系图谱）

- [[工程架构/本地明文与Git自愈同步]]
- [[复盘归档/2026-W48-周复盘]]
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
  "conflictHealing": "记录级 LWW 合并 + 3 天墓碑保护"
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
- 落地十一套古典诗意主题全桌面界面升级（9 大视图 + 5 类独立悬浮小窗）。
- 打通本地智能体 MCP 接入中枢与知识库阅读态勾选清单回写。
`,
      },
    },
  };
}

const DEMO_EXT_ROOT_ID = 'ext_product_docs';

/** 构建官网演示模式下的外部挂载文件夹文档集（展示多文件夹原地直开能力） */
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

## Direct Multi-Folder Highlights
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

## 多文件夹原地编辑核心能力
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
