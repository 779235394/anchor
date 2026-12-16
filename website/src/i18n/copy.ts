export type Lang = 'zh' | 'en';
export type ThemeMode = 'dark' | 'light';
export type AccentKey = 'brass' | 'blue' | 'chart' | 'green' | 'graphite';

export const WEBSITE_URL = 'https://779235394.github.io/anchor/';
export const REPO_SLUG = '779235394/anchor';
export const REPO_URL = `https://github.com/${REPO_SLUG}`;
export const RELEASES_URL = `${REPO_URL}/releases`;
export const CHANGELOG_URL = `${REPO_URL}/blob/main/CHANGELOG.md`;
export const FALLBACK_VERSION = '1.5.0';

export interface SiteCopy {
  nav: {
    showcase: string;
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
      id: 'kanban' | 'schedule' | 'capture' | 'knowledge' | 'mobile' | 'review';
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
      principles: '核心内核',
      highlights: '细节亮点',
      download: '下载安装',
      themeToLight: '切至海图白浅色',
      themeToDark: '切至深海石墨深色',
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
      subtext: '以「深海 · 液态玻璃」为界面语言：待办与今日锚点表盘、四列看板、农历排期、海图室 Markdown 与 PDF 知识库、悬链剪贴板、窗口截图与离线 OCR 翻译、航海日志复盘及手机扫码直连，数据以纯文本保存在你的电脑上。',
      stageTodoTitle: '今天推进',
      stageTodoItems: [
        { id: 'h1', text: '评审 Q4 核心接口方案并确认边界', prio: 'P1', done: false },
        { id: 'h2', text: '整理客户反馈存为知识库文档', prio: 'P2', done: true },
        { id: 'h3', text: '验收 Anchor v1.5.0 深海与液态玻璃全端换代', prio: 'P1', done: false },
      ],
      stageQuickLabel: '全局快速记录',
      stageQuickHint: '在任何应用中按快捷键打开',
      stageSyncLabel: 'Git 明文同步',
      stageSyncValue: '已同步 · 零冲突',
      stageStickyTitle: '桌面置顶便签',
      stageStickyBody: '15:30 站会确认导出 PDF 页边距与深海暗色高光对比度',
    },
    showcase: {
      heading: '每一项核心能力，现在就能动手体验',
      subtext: '这不是静态截图。点击切换六大高频工作流，直接勾选待办、推进看板、弹出快捷小窗或触发手机实时同步。',
      autoPlayOn: '自动演示中',
      autoPlayPaused: '互动接管中',
      interactiveTip: '点击任意控件即可接管操作',
      tabs: [
        {
          id: 'kanban',
          label: '待办与四列看板',
          shortLabel: '待办看板',
          summary: '今日锚点 24 刻度表盘、声呐完成反馈与四态航线状态条，卡片在四列看板间弹簧流转。',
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
          label: '海图室 Markdown & PDF 知识库',
          shortLabel: '海图室知识库',
          summary: '阅读、编辑、源码、分屏四平级模式：双主题自适应磨砂纸面，分屏支持可视化或源码对照预览并绘制黄铜航线，配水深计大纲与 .pdf 预览。',
        },
        {
          id: 'mobile',
          label: '手机扫码跨网协作',
          shortLabel: '手机扫码',
          summary: '电脑作为本地主机，内置加密通道，手机免装 App 扫码实时双向同步，与桌面共用深海液态玻璃界面。',
        },
        {
          id: 'review',
          label: '航海日志复盘',
          shortLabel: '航海日志',
          summary: '横向仪表读数条、完成率水深计与 5 级水深热力日历，支持复制 Markdown 或存为知识库文档。',
        },
      ],
    },
    principles: {
      heading: '四条不可妥协的工程底线',
      subtext: '软件应该长期服务你的专注与数据主权，而不是把个人积累锁进封闭云端。',
      cards: [
        {
          id: 'local',
          title: '100% 本地明文文件夹',
          body: '所有任务、项目、灵感、便签与知识库文档以标准 UTF-8 JSON、真实 .md 与 .pdf 文件躺在你的磁盘里。随时用 VS Code、Typora、Git 或本地 AI 直接读写。',
          points: ['无专有数据库黑盒', 'Rust 原子写盘防损坏', '附件便携相对路径归档'],
        },
        {
          id: 'git',
          title: '任意 Git 同步与无损合并',
          body: '不绑定任何云厂商。支持 Gitee、GitLab、GitHub 与自建私有 Git，多端离线修改冲突时按记录级 LWW 自动合并，绝不丢一条数据。',
          points: ['自动推送默认关闭，掌控感在线', '临时 ASKPASS 本机凭据隔离', '30 天软删除墓碑防误复活'],
        },
        {
          id: 'native',
          title: 'Rust + Tauri 2 原生内核',
          body: '告别臃肿网页套壳。启动秒开、低内存常驻系统托盘，macOS 端通过原生 NSPanel 突破全屏空间遮挡，支持 Ed25519 数字签名应用内原地直更。',
          points: ['macOS Universal + Windows x64', '每小时静默检测与签名校验', '外部文件变动 500ms 热重载'],
        },
        {
          id: 'glass',
          title: '深海 · 液态玻璃四级材质体系',
          body: '海图白与深海石墨双主题，搭配 G0 等深线画布、G1 原生透光窗口玻璃、G2 滑动镜头控件与 G3 厚玻璃浮层。拖动下方滑杆，现场对比深浅双态质感。',
          points: ['macOS Sidebar / Win11 Mica / Win10 实色分级适配', '严守长列表零模糊 60fps 性能边界', '桌面、独立小窗与移动端令牌同源'],
        },
      ],
      compareObsidian: '深海石墨 Dark',
      comparePorcelain: '海图白 Light',
      compareDragHint: '左右拖动对比材质',
      gitConflictBtn: '模拟双端冲突并自动合并',
      gitResolvedLabel: '已按记录级 LWW 无损合流，零手工解冲突',
    },
    bento: {
      heading: '把顺手藏进每一次高频操作',
      subtext: '没有花哨打扰，每一处微交互都围绕高密度个人工作反复打磨。',
      spotlightTitle: 'Spotlight 跨模块瞬搜',
      spotlightDesc: '按下 ⌘K，毫秒直达任意待办、项目、知识库文档、灵感与附件。试试输入关键词：',
      spotlightPlaceholder: '试试输入「排期」「知识库」「PDF」…',
      accentTitle: '五档航海强调色切换',
      accentDesc: '以黄铜为默认主色，点击色点即时切换整页与嵌入沙箱强调色。',
      accentNames: {
        brass: '黄铜',
        blue: '深海蓝',
        chart: '海图青',
        green: '航标绿',
        graphite: '石墨',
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
      screenshotDesc: '零编码冻结当前屏，自动预选窗口并提供 5 项标注；内置双端离线 OCR 划选提字、单语言包原位覆盖翻译及锁等比跨全屏贴图。',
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
        { title: '按需开启同步', detail: '单机纯本地明文落盘；多设备办公时在设置页绑定私有 Git 仓库。' },
        { title: '随时跨端衔接', detail: '按 ⌥ Space 在任何应用中记录，离开电脑时手机扫码继续编辑。' },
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
      principles: 'Core Engine',
      highlights: 'Craft',
      download: 'Download',
      themeToLight: 'Switch to Chart White Light',
      themeToDark: 'Switch to Deep Sea Slate Dark',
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
        'Deep Sea & Liquid Glass design language across desktop and mobile: Today Gauge tasks, Kanban, lunar schedule, Chartroom Markdown & PDF knowledge base, clothesline clipboard, screenshot OCR & translation, and QR mobile sync. Your data stays on your computer as plain text.',
      stageTodoTitle: 'Today Focus',
      stageTodoItems: [
        { id: 'h1', text: 'Finalize Q4 API schema boundaries', prio: 'P1', done: false },
        { id: 'h2', text: 'Save field notes as a knowledge doc', prio: 'P2', done: true },
        { id: 'h3', text: 'Review Anchor v1.5.0 Deep Sea Liquid Glass redesign', prio: 'P1', done: false },
      ],
      stageQuickLabel: 'Quick Capture',
      stageQuickHint: 'Open from any app via shortcut',
      stageSyncLabel: 'Git Plain-Text Sync',
      stageSyncValue: 'Synced, zero conflicts',
      stageStickyTitle: 'Pinned Sticky',
      stageStickyBody: '15:30 review: verify A4 PDF margins and dark-mode contrast',
    },
    showcase: {
      heading: 'Try every workflow right here',
      subtext:
        'No static mockups. Switch across six live mini workspaces to check tasks, drag cards, trigger quick capture, or watch mobile sync fire.',
      autoPlayOn: 'Auto touring',
      autoPlayPaused: 'Interactive mode',
      interactiveTip: 'Click any control to take over',
      tabs: [
        {
          id: 'kanban',
          label: 'Tasks & Kanban',
          shortLabel: 'Kanban',
          summary: '24-tick Today Gauge, sonar completion rings, four-node status route, and spring-physics Kanban flow.',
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
          label: 'Chartroom Markdown & PDF Docs',
          shortLabel: 'Chartroom',
          summary: 'Four peer modes (Read, Edit, Source, Split): dual-theme frosted paper, visual or source live split preview with brass connector, depth-gauge outline, and inline PDF preview.',
        },
        {
          id: 'mobile',
          label: 'QR Mobile Companion',
          shortLabel: 'Mobile',
          summary: 'Your desktop serves as a private host over an encrypted tunnel. Scan once to edit from any network with the same Deep Sea Liquid Glass UI.',
        },
        {
          id: 'review',
          label: 'Ship Log Review',
          shortLabel: 'Review',
          summary: 'Horizontal instrument gauges, completion depth meter, and 5-level heatmap calendar with Markdown export.',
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
          points: ['Auto-push stays off by default', 'Ephemeral ASKPASS credential isolation', '30-day soft-delete tombstones'],
        },
        {
          id: 'native',
          title: 'Rust + Tauri 2 Native Core',
          body: 'Instant startup with tiny memory footprint. Native macOS NSPanel floats over fullscreen spaces, backed by Ed25519-signed in-app auto-updates.',
          points: ['macOS Universal + Windows x64', 'Hourly quiet update checks & signature verification', '500ms external file hot-reload'],
        },
        {
          id: 'glass',
          title: 'Deep Sea & Liquid Glass Material Tiers',
          body: 'Chart White and Deep Sea Slate palettes built on G0 bathymetric canvas, G1 native window glass, G2 sliding lens controls, and G3 thick glass overlays. Drag the divider below to compare both themes.',
          points: ['macOS Sidebar, Windows 11 Mica & Windows 10 solid adaptation', 'Zero-blur long lists for steady 60fps scrolling', 'Shared tokens across desktop, floating windows & mobile'],
        },
      ],
      compareObsidian: 'Deep Sea Slate',
      comparePorcelain: 'Chart White',
      compareDragHint: 'Drag to compare surfaces',
      gitConflictBtn: 'Simulate conflict & auto-merge',
      gitResolvedLabel: 'Merged cleanly via record-level LWW',
    },
    bento: {
      heading: 'Details built for daily speed',
      subtext: 'Every shortcut and safeguard works quietly in the background.',
      spotlightTitle: 'Instant Spotlight Search',
      spotlightDesc: 'Press ⌘K to jump across tasks, projects, Markdown docs, and attachments. Try typing below:',
      spotlightPlaceholder: 'Try "Calendar", "Docs", "PDF"…',
      accentTitle: 'Five Nautical Accent Colors',
      accentDesc: 'Led by Brass by default. Click any swatch to update both the page and embedded app sandbox.',
      accentNames: {
        brass: 'Brass',
        blue: 'Deep Blue',
        chart: 'Chart Teal',
        green: 'Beacon Green',
        graphite: 'Graphite',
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
      screenshotDesc: 'Zero-encode screen freeze with window auto-snap, 5 annotations, native offline OCR selection, in-place translation, and fullscreen aspect-locked pins.',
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
        { title: 'Sync on your terms', detail: 'Stay 100% offline or bind your private Git repository in Settings.' },
        { title: 'Capture anywhere', detail: 'Hit ⌥ Space on desktop or scan the QR code from your phone.' },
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
