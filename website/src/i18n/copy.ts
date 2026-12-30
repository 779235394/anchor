export type Lang = 'zh' | 'en';
export type ThemeMode = 'dark' | 'light';
export type AccentKey = 'brass' | 'blue' | 'chart' | 'green' | 'graphite';

export const WEBSITE_URL = 'https://779235394.github.io/anchor/';
export const REPO_SLUG = '779235394/anchor';
export const REPO_URL = `https://github.com/${REPO_SLUG}`;
export const RELEASES_URL = `${REPO_URL}/releases`;
export const CHANGELOG_URL = `${REPO_URL}/blob/main/CHANGELOG.md`;
export const FALLBACK_VERSION = '1.8.5';

export interface SiteCopy {
  nav: {
    showcase: string;
    agentMcp: string;
    principles: string;
    highlights: string;
    download: string;
    themeToLight: string;
    themeToDark: string;
    langLabel: string;
  };
  cta: {
    downloadMac: string;
    downloadWin: string;
    downloadDefault: string;
    viewGithub: string;
    allReleases: string;
  };
  hero: {
    titleLine1: string;
    titleLine2: string;
    subtext: string;
    stageTodoTitle: string;
    stageTodoItems: Array<{ id: string; text: string; prio: 'P1' | 'P2' | 'P3'; done: boolean }>;
    stageQuickLabel: string;
    stageQuickHint: string;
    stageSyncLabel: string;
    stageSyncValue: string;
    stageStickyTitle: string;
    stageStickyBody: string;
  };
  showcase: {
    heading: string;
    subtext: string;
    autoPlayOn: string;
    autoPlayPaused: string;
    interactiveTip: string;
    tabs: Array<{
      id: 'kanban' | 'schedule' | 'capture' | 'knowledge' | 'mcp' | 'review';
      label: string;
      shortLabel: string;
      summary: string;
    }>;
  };
  principles: {
    heading: string;
    subtext: string;
    cards: Array<{
      id: 'local' | 'git' | 'native' | 'glass';
      title: string;
      body: string;
      points: string[];
    }>;
    compareObsidian: string;
    comparePorcelain: string;
    compareDragHint: string;
    gitConflictBtn: string;
    gitResolvedLabel: string;
  };
  bento: {
    heading: string;
    subtext: string;
    spotlightTitle: string;
    spotlightDesc: string;
    spotlightPlaceholder: string;
    accentTitle: string;
    accentDesc: string;
    accentNames: Record<AccentKey, string>;
    pasteTitle: string;
    pasteDesc: string;
    pasteTrigger: string;
    pasteArchived: string;
    snapshotTitle: string;
    snapshotDesc: string;
    snapshotRestore: string;
    snapshotRestored: string;
    panelTitle: string;
    panelDesc: string;
    clotheslineTitle: string;
    clotheslineDesc: string;
    clotheslinePlaceholder: string;
    screenshotTitle: string;
    screenshotDesc: string;
    markdownTitle: string;
    markdownDesc: string;
    multiFolderTitle: string;
    multiFolderDesc: string;
    sovereigntyTitle: string;
    sovereigntyDesc: string;
  };
  downloads: {
    heading: string;
    subtext: string;
    recommended: string;
    macTitle: string;
    macDesc: string;
    macFileNote: string;
    winTitle: string;
    winDesc: string;
    winFileNote: string;
    msiAlt: string;
    latestLabel: string;
    loadingRelease: string;
    releaseNotesToggle: string;
    releaseNotesHide: string;
    fallbackNotice: string;
    stepsTitle: string;
    steps: Array<{ title: string; detail: string }>;
  };
  footer: {
    tagline: string;
    repo: string;
    releases: string;
    changelog: string;
    copyright: string;
    rights: string;
  };
}

export const SITE_COPY: Record<Lang, SiteCopy> = {
  zh: {
    nav: {
      showcase: '交互演示',
      agentMcp: '智能体接入',
      principles: '核心内核',
      highlights: '细节亮点',
      download: '下载安装',
      themeToLight: '切换浅色模式',
      themeToDark: '切换深色模式',
      langLabel: 'EN',
    },
    cta: {
      downloadMac: '下载 macOS 通用版',
      downloadWin: '下载 Windows 64 位',
      downloadDefault: '下载桌面版',
      viewGithub: '查看 GitHub',
      allReleases: '查看全部版本',
    },
    hero: {
      titleLine1: '锚定每天最重要的一件事',
      titleLine2: '本地优先的个人工作台',
      subtext: '内置十一套古典诗意全局主题与本地智能体接入（MCP）中枢：融合单框待办、四列看板、农历排期、无缝整面 Markdown 与 PDF 知识库（含知识星球引用图谱与原地直开多文件夹）、顶部剪贴板历史、窗口截图与离线 OCR 原位翻译、多维复盘及通用 Git 同步，数据以纯文本保存在你的电脑上。',
      stageTodoTitle: '今天推进',
      stageTodoItems: [
        { id: 'h1', text: '评审 Q4 核心接口方案并确认边界', prio: 'P1', done: false },
        { id: 'h2', text: '通过 MCP 把修复计划沉淀到知识库', prio: 'P2', done: true },
        { id: 'h3', text: '验收 Anchor v1.8.5 知识库动态小锚手与极简最近编辑页', prio: 'P1', done: false },
      ],
      stageQuickLabel: '全局快速记录',
      stageQuickHint: '在任何全屏应用上方按快捷键即刻记下',
      stageSyncLabel: 'Git 明文同步',
      stageSyncValue: '已同步 · 零冲突',
      stageStickyTitle: '原地直开多文件夹 · ⌘⇧O',
      stageStickyBody: '直接打开本机任意项目目录编辑 .md，保留原编码与回收站防误删',
    },
    showcase: {
      heading: '每一项核心能力，现在就能动手体验',
      subtext: '这不是静态截图。点击切换六大高频工作流，直接勾选待办、推进看板、弹出快捷小窗或体验多目录知识库。',
      autoPlayOn: '自动演示中',
      autoPlayPaused: '互动接管中',
      interactiveTip: '点击任意控件即可接管操作',
      tabs: [
        {
          id: 'kanban',
          label: '待办与四列看板',
          shortLabel: '待办看板',
          summary: '水波弧形窄轨与同心圆形浮岛释放宽阔视野，配合细腻完成反馈与四态进度条，卡片在四列看板间自然流转。',
        },
        {
          id: 'schedule',
          label: '农历日程排期',
          shortLabel: '日程排期',
          summary: '零依赖农历与跨天连续排期条，支持从待排期池拖入日历格，月与周时间轴自由切换。',
        },
        {
          id: 'capture',
          label: '悬浮小窗、便签与截图翻译',
          shortLabel: '悬浮与截图',
          summary: '四组全局快捷键跨全屏响应：快速记录浮窗、六色置顶便签、悬链剪贴板，以及窗口截图贴图与离线 OCR 翻译。',
        },
        {
          id: 'knowledge',
          label: '本地 Markdown & PDF 知识库',
          shortLabel: '知识库',
          summary: '阅读、编辑、源码、分屏四平级模式：双模式自适应柔和纸面，分屏支持可视化或源码对照预览与光标联动，配悬浮大纲与 .pdf 预览。',
        },
        {
          id: 'mcp',
          label: '本地智能体 MCP 接入',
          shortLabel: '智能体接入',
          summary: '仅绑定本机回环地址，一步配置接入主流智能体客户端，一句话沉淀计划文档并实时联动桌面工作台。',
        },
        {
          id: 'review',
          label: '多维个人复盘',
          shortLabel: '复盘统计',
          summary: '横向数据条、完成率统计仪表与 5 级热力日历，支持复制 Markdown 或存为知识库文档。',
        },
      ],
    },
    principles: {
      heading: '四条不可妥协的工程底线',
      subtext: '软件应该长期服务你的专注与数据主权，而不是把个人积累锁进封闭云端。',
      cards: [
        {
          id: 'local',
          title: '100% 本地明文与外部多文件夹直开',
          body: '工作区数据以标准 UTF-8 JSON、.md 与 .pdf 落盘，同时支持 ⌘O / ⌘⇧O 原地直开本机任意外部目录与单文件。完整保留原 CRLF / BOM 编码，删除统一移入系统回收站防误删。',
          points: ['工作区与任意外部目录并列原地编辑', 'Rust 原子写盘 + 系统回收站防误删', '外部图片按同名 .assets/ 自动归档迁移'],
        },
        {
          id: 'git',
          title: '任意 Git 同步与无损合并',
          body: '不绑定任何云厂商。支持 Gitee、GitLab、GitHub 与自建私有 Git，多端离线修改冲突时按记录级 LWW 自动合并，绝不丢一条数据。',
          points: ['自动推送默认关闭，掌控感在线', '临时 ASKPASS 本机凭据隔离', '3 天软删除墓碑防误复活'],
        },
        {
          id: 'native',
          title: 'Rust + Tauri 2 原生内核',
          body: '告别臃肿网页套壳。启动秒开、低内存常驻系统托盘，macOS 端通过原生 NSPanel 突破全屏空间遮挡，支持 Ed25519 数字签名应用内原地直更。',
          points: ['macOS Universal + Windows x64', '每小时静默检测与签名校验', '外部文件变动 500ms 热重载'],
        },
        {
          id: 'glass',
          title: '十一套古典诗意主题与水波液态玻璃体系',
          body: '内置十一套古典诗意全局主题与深浅双模式，左侧采用常驻水波弧形窄轨与同心圆形浮岛，左下角随时一键切换全局主题。拖动下方滑杆，现场对比真实桌面端深浅双态质感。',
          points: ['十一套古典诗意全局主题，左下角任意模块一键速切', '常驻水波弧形窄轨与长列表零模糊 60fps 流畅滚动', '桌面主窗口与五类独立悬浮小窗视觉令牌同源'],
        },
      ],
      compareObsidian: '深色模式',
      comparePorcelain: '浅色模式',
      compareDragHint: '左右拖动对比深浅主题',
      gitConflictBtn: '模拟双端冲突并自动合并',
      gitResolvedLabel: '已按记录级 LWW 无损合流，零手工解冲突',
    },
    bento: {
      heading: '把顺手藏进每一次高频操作',
      subtext: '没有花哨打扰，每一处微交互都围绕高密度个人工作反复打磨。',
      spotlightTitle: 'Spotlight 跨模块瞬搜',
      spotlightDesc: '按下 ⌘K，毫秒直达全部待办、项目、工作区知识库、本机外部目录与 .pdf 附件。试试输入关键词：',
      spotlightPlaceholder: '试试输入「外部」「排期」「PDF」…',
      accentTitle: '十一套诗意主题与强调色切换',
      accentDesc: '桌面端内置十一套古典诗意全局主题（左侧栏左下角一键速切）；此处点击即可实时预览深浅双模式与五档强调色联动效果。',
      accentNames: {
        brass: '主题配色 1',
        blue: '主题配色 2',
        chart: '主题配色 3',
        green: '主题配色 4',
        graphite: '主题配色 5',
      },
      pasteTitle: '粘贴截图与本地路径',
      pasteDesc: '在正文或检视器中粘贴截图或本地文件路径，自动归档至工作区附件目录。',
      pasteTrigger: '模拟粘贴截图',
      pasteArchived: '已归档至 attachments/shot-04.png',
      snapshotTitle: '7 天自动滚动快照',
      snapshotDesc: '每日首次写入自动留存恢复点，配合损坏文件备份恢复，降低误操作风险。',
      snapshotRestore: '校验快照状态',
      snapshotRestored: '已校验 7 份快照完整可用',
      panelTitle: '四组全局快捷键与托盘计数',
      panelDesc: 'macOS 与 Windows 统一图标，4 组全局快捷键防重录制，跨全屏窗口即时响应。',
      clotheslineTitle: '顶部「悬链衣夹」剪贴板历史',
      clotheslineDesc: '全透明弧形悬链挂卡，跳过文件与密码隐私且独立缓存不入 Git；支持给图片与文本重命名与关键词检索。',
      clotheslinePlaceholder: '试试搜索「发票」「色值」「API」…',
      screenshotTitle: '窗口截图、离线 OCR 翻译与屏幕贴图',
      screenshotDesc: '零编码冻结当前屏，自动预选窗口并提供 5 项标注（标注后在选区空白处双击可直接确认复制）；内置双端离线 OCR 划选提字、9 语种离线原位覆盖翻译及锁等比跨全屏贴图。',
      markdownTitle: '无缝整面 Markdown 创作与知识星球图谱',
      markdownDesc: '阅读、编辑、源码、分屏全模式采用整块无缝纸面画布并内嵌立体多星系「知识星球」引用图谱；配十一套古典诗意主题排版、Typora 快捷键、KaTeX 公式、Mermaid 图表、历史 Diff 与桌面高清长图/A4 矢量 PDF 导出。',
      multiFolderTitle: '直开本机任意文件夹与实时增量热刷新',
      multiFolderDesc: '像独立编辑器一样原地打开电脑上任意项目目录，新建文档与空文件夹实时同步呈现、单根增量扫描零卡顿、同名 .assets/ 自动迁移，误删统一移入系统回收站。',
      sovereigntyTitle: '本地优先，无账号绑定',
      sovereigntyDesc: '无强制登录、无广告推荐、无示例数据。打开即是一个干净的个人工作台。',
    },
    downloads: {
      heading: '立即下载 Anchor 桌面版',
      subtext: '免费下载安装器，支持 macOS（Apple Silicon 与 Intel 通用）及 Windows 64 位。',
      recommended: '推荐你的系统',
      macTitle: 'macOS 通用版',
      macDesc: '原生支持 Apple Silicon（M 系列）与 Intel 芯片',
      macFileNote: 'Universal .dmg 直接拖入应用程序',
      winTitle: 'Windows 64 位',
      winDesc: '支持 Windows 10 / 11，提供 NSIS 与 MSI 双安装器',
      winFileNote: 'x64-setup.exe 一键静默安装',
      msiAlt: '下载 .msi 企业安装包',
      latestLabel: '当前最新版本',
      loadingRelease: '正在同步 GitHub Releases 最新版本…',
      releaseNotesToggle: '查看本版更新日志',
      releaseNotesHide: '收起更新日志',
      fallbackNotice: '已切换至 GitHub Releases 官方下载通道',
      stepsTitle: '三步开始今天的工作',
      steps: [
        { title: '安装后打开即用', detail: '无需注册账号，首次打开自动创建干净的本地工作区目录。' },
        { title: '一步直连外部智能体', detail: '在「设置与数据 → 智能体接入」开启本地 MCP 服务，复制配置即可接入主流智能体沉淀文档与任务。' },
        { title: '随时跨机明文同步', detail: '按 ⌥ Space 在任何全屏应用中记录，多台电脑协同时绑定任意私有 Git 仓库即可无损合并同步。' },
      ],
    },
    footer: {
      tagline: '本地优先的跨平台个人深度工作台',
      repo: 'GitHub 仓库',
      releases: '全部版本',
      changelog: '更新日志',
      copyright: '© 2026 Anchor（锚点）',
      rights: 'All Rights Reserved',
    },
  },
  en: {
    nav: {
      showcase: 'Live Demos',
      agentMcp: 'MCP Hub',
      principles: 'Core Engine',
      highlights: 'Craft',
      download: 'Download',
      themeToLight: 'Switch to Light Mode',
      themeToDark: 'Switch to Dark Mode',
      langLabel: '中文',
    },
    cta: {
      downloadMac: 'Download for macOS',
      downloadWin: 'Download for Windows',
      downloadDefault: 'Download Anchor',
      viewGithub: 'GitHub',
      allReleases: 'All Releases',
    },
    hero: {
      titleLine1: 'Anchor what matters most',
      titleLine2: 'Local-first personal workspace',
      subtext:
        'Eleven poetic global themes, a sculpted wave-rail dock, and a built-in local MCP Agent Hub: single-box tasks, Kanban, lunar schedule, seamless full-bleed Markdown & PDF knowledge base with direct multi-folder editing & knowledge graph, clipboard history, offline OCR screenshot translation, personal reviews, 7-section searchable Settings, and Git sync.',
      stageTodoTitle: 'Today Focus',
      stageTodoItems: [
        { id: 'h1', text: 'Finalize Q4 API schema boundaries', prio: 'P1', done: false },
        { id: 'h2', text: 'Archive refactoring plan via local MCP hub', prio: 'P2', done: true },
        { id: 'h3', text: 'Verify Anchor v1.8.5 animated KB mascot & clean Recent view', prio: 'P1', done: false },
      ],
      stageQuickLabel: 'Quick Capture',
      stageQuickHint: 'Open above any fullscreen app via shortcut',
      stageSyncLabel: 'Git Plain-Text Sync',
      stageSyncValue: 'Synced, zero conflicts',
      stageStickyTitle: 'Open Any Folder · ⌘⇧O',
      stageStickyBody: 'Edit external local Markdown repos in place with OS Trash safety',
    },
    showcase: {
      heading: 'Try every workflow right here',
      subtext:
        'No static mockups. Switch across six live mini workspaces to check tasks, drag cards, trigger quick capture, or explore multi-folder docs.',
      autoPlayOn: 'Auto touring',
      autoPlayPaused: 'Interactive mode',
      interactiveTip: 'Click any control to take over',
      tabs: [
        {
          id: 'kanban',
          label: 'Tasks & Kanban',
          shortLabel: 'Kanban',
          summary: 'Wave-rail dock with concentric active island, crisp completion feedback, four-state status bar, and spring-physics Kanban flow.',
        },
        {
          id: 'schedule',
          label: 'Calendar & Lunar',
          shortLabel: 'Schedule',
          summary: 'Zero-dependency lunar calendar with multi-day schedule bars and month/week timeline switching.',
        },
        {
          id: 'capture',
          label: 'Floating Tools & OCR Screenshot',
          shortLabel: 'Capture',
          summary: 'Four fullscreen shortcuts for quick capture, six-tone stickies, clothesline clipboard, and screenshot pins with offline OCR & translation.',
        },
        {
          id: 'knowledge',
          label: 'Local Markdown & PDF Knowledge Base',
          shortLabel: 'Docs',
          summary: 'Four peer modes (Read, Edit, Source, Split): adaptive frosted paper across themes, visual or source live split preview with cursor sync, floating outline, and inline PDF preview.',
        },
        {
          id: 'mcp',
          label: 'Local MCP Agent Hub',
          shortLabel: 'MCP Hub',
          summary: 'Loopback-only MCP endpoint connecting 8 frontier AI clients in one step to archive plans and update tasks live.',
        },
        {
          id: 'review',
          label: 'Multi-Range Review',
          shortLabel: 'Review',
          summary: 'Horizontal progress bars, completion meter, and 5-level heatmap calendar with Markdown export.',
        },
      ],
    },
    principles: {
      heading: 'Four non-negotiable engineering choices',
      subtext: 'Built for longevity, readability, and calm focus without vendor lock-in.',
      cards: [
        {
          id: 'local',
          title: '100% Plain-Text Local Ownership',
          body: 'Tasks, projects, notes, stickies, and Markdown/PDF docs live as clean standard files inside your chosen folder. Open them anytime with VS Code, Typora, Git, or local AI tools.',
          points: ['Zero opaque binary database', 'Rust atomic write (tmp -> fsync -> rename)', 'Portable relative attachment paths'],
        },
        {
          id: 'git',
          title: 'Bring-Your-Own Git with LWW Healing',
          body: 'Connect Gitee, GitLab, GitHub, or self-hosted Git. When offline edits collide across macOS and Windows, record-level LWW merges safely without losing a line.',
          points: ['Auto-push stays off by default', 'Ephemeral ASKPASS credential isolation', '3-day soft-delete tombstones'],
        },
        {
          id: 'native',
          title: 'Rust + Tauri 2 Native Core',
          body: 'Instant startup with tiny memory footprint. Native macOS NSPanel floats over fullscreen spaces, backed by Ed25519-signed in-app auto-updates.',
          points: ['macOS Universal + Windows x64', 'Hourly quiet update checks & signature verification', '500ms external file hot-reload'],
        },
        {
          id: 'glass',
          title: '11 Poetic Global Themes & Wave-Rail Liquid Glass',
          body: 'Eleven classical poetic global themes with dark & light modes, paired with a sculpted wave-rail sidebar and one-click bottom-left theme switcher. Drag the divider below to compare real desktop modes.',
          points: ['11 poetic global themes switchable from any view via bottom-left popover', 'Wave-rail dock & zero-blur long lists for steady 60fps scrolling', 'Shared visual tokens across main desktop window & all 5 floating overlays'],
        },
      ],
      compareObsidian: 'Dark Mode',
      comparePorcelain: 'Light Mode',
      compareDragHint: 'Drag to compare themes',
      gitConflictBtn: 'Simulate conflict & auto-merge',
      gitResolvedLabel: 'Merged cleanly via record-level LWW',
    },
    bento: {
      heading: 'Details built for daily speed',
      subtext: 'Every shortcut and safeguard works quietly in the background.',
      spotlightTitle: 'Instant Spotlight Search',
      spotlightDesc: 'Press ⌘K to jump across tasks, projects, Markdown docs, and attachments. Try typing below:',
      spotlightPlaceholder: 'Try "Calendar", "Docs", "PDF"…',
      accentTitle: '11 Poetic Themes & Live Accent Preview',
      accentDesc: 'Desktop ships with 11 classical poetic themes (switchable anytime from the bottom-left dock); preview dark/light modes and 5 accents live across the page and sandbox.',
      accentNames: {
        brass: 'Theme 1',
        blue: 'Theme 2',
        chart: 'Theme 3',
        green: 'Theme 4',
        graphite: 'Theme 5',
      },
      pasteTitle: 'Paste Screenshots & Local Paths',
      pasteDesc: 'Paste screenshots or local file paths anywhere to archive them cleanly into your attachments folder.',
      pasteTrigger: 'Simulate paste',
      pasteArchived: 'Saved to attachments/shot-04.png',
      snapshotTitle: '7-Day Rolling Snapshots',
      snapshotDesc: 'Automatic daily recovery points with backup protection keep your workspace safe.',
      snapshotRestore: 'Verify snapshots',
      snapshotRestored: '7 daily snapshots verified healthy',
      panelTitle: 'Four Global Hotkeys & Tray Badge',
      panelDesc: 'Unified native icons on macOS and Windows with conflict-safe custom recording across all four overlays.',
      clotheslineTitle: 'Top Clothesline Clipboard History',
      clotheslineDesc: 'Transparent catenary rope overlay stored in local cache (never in Git). Skips file copies and passwords, and supports inline card naming for fast image search.',
      clotheslinePlaceholder: 'Try "Invoice", "#D69838", "API"…',
      screenshotTitle: 'Window Screenshot, Offline OCR & Screen Pins',
      screenshotDesc: 'Zero-encode screen freeze with window auto-snap, 5 annotations (double-click empty area anytime to confirm & copy), native offline OCR selection, 9-language in-place translation, and fullscreen aspect-locked pins.',
      markdownTitle: 'Seamless Markdown & Knowledge Planet Graph',
      markdownDesc: 'Full-bleed Read, Edit, Source, and Split paper canvas plus an embedded 3D multi-galaxy Knowledge Planet link graph, 11 poetic themes, Typora shortcuts, KaTeX, Mermaid, local diffs, and desktop PNG/A4 vector PDF export.',
      multiFolderTitle: 'Open Any Local Folder & Live Incremental Sync',
      multiFolderDesc: 'Open local project folders in place via ⌘O / ⌘⇧O with live refresh for new files and empty folders, single-root incremental scans, sibling .assets/ migration, and OS Trash safety.',
      sovereigntyTitle: 'Local-first, zero accounts',
      sovereigntyDesc: 'No mandatory sign-in, no ads, and no sample data clutter. Just a clean personal workspace.',
    },
    downloads: {
      heading: 'Download Anchor for Desktop',
      subtext: 'Signed native installers for macOS (Apple Silicon & Intel Universal) and Windows 64-bit.',
      recommended: 'Detected for your OS',
      macTitle: 'macOS Universal',
      macDesc: 'Native binary for both Apple Silicon and Intel Macs',
      macFileNote: 'Universal .dmg installer',
      winTitle: 'Windows 64-bit',
      winDesc: 'Windows 10 / 11 with NSIS setup and MSI options',
      winFileNote: 'x64-setup.exe installer',
      msiAlt: 'Download .msi package',
      latestLabel: 'Latest release',
      loadingRelease: 'Checking GitHub Releases for latest version…',
      releaseNotesToggle: 'View release notes',
      releaseNotesHide: 'Hide release notes',
      fallbackNotice: 'Using direct GitHub Releases channel',
      stepsTitle: 'Up and running in three steps',
      steps: [
        { title: 'Open and work immediately', detail: 'Zero login gates. Anchor creates a clean local folder on first launch.' },
        { title: 'Connect AI agents in 1 step', detail: 'Enable MCP in Settings & Data → Agent Hub and paste one preset into your favorite AI client.' },
        { title: 'Capture & sync across Macs/PCs', detail: 'Hit ⌥ Space over any fullscreen app, and connect any private Git repo for lossless multi-computer sync.' },
      ],
    },
    footer: {
      tagline: 'Local-first personal desktop workbench',
      repo: 'GitHub Repository',
      releases: 'Releases',
      changelog: 'Changelog',
      copyright: '© 2026 Anchor',
      rights: 'All Rights Reserved',
    },
  },
};
