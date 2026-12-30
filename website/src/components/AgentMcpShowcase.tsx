import { useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import {
  ArrowRight,
  BookOpenText,
  CalendarBlank,
  ChartBar,
  Check,
  CheckSquare,
  Copy,
  FolderOpen,
  Lightbulb,
  LockKey,
  PlugsConnected,
  PushPin,
  ShieldCheck,
  TerminalWindow,
  Trash,
} from '@phosphor-icons/react';
import type { Lang } from '@/i18n/copy';
import { SpecularCard } from './SpecularCard';

interface AgentMcpShowcaseProps {
  lang: Lang;
}

type PromptScenarioId =
  | 'archive'
  | 'switchDir'
  | 'externalEdit'
  | 'tasksSchedule'
  | 'stickyNote'
  | 'reviewDelete';

interface McpCapabilityItem {
  id: string;
  icon: 'docs' | 'archive' | 'tasks' | 'schedule' | 'notes' | 'sticky' | 'review';
  titleZh: string;
  titleEn: string;
  descZh: string;
  descEn: string;
}

interface PromptExampleItem {
  id: PromptScenarioId;
  tabZh: string;
  tabEn: string;
  promptZh: string;
  promptEn: string;
  stepsZh: string[];
  stepsEn: string[];
  resultZh: string;
  resultEn: string;
}

const SUPPORTED_CLIENTS: readonly string[] = [
  'Antigravity',
  'Codex',
  'Claude Code',
  'GLM / 智谱',
  'DeepSeek / Cherry',
  'Cursor',
  'OpenCode',
  'stdio 桥接',
];

const MCP_CAPABILITIES: readonly McpCapabilityItem[] = [
  {
    id: 'docs',
    icon: 'docs',
    titleZh: '多根知识库读写（含外部项目目录）',
    titleEn: 'Multi-Root Docs & External Folders',
    descZh: '统一检索、阅读、编辑与整理工作区知识库及全部已打开的外部文件夹与单篇文档，改写前自动保存本地历史快照。',
    descEn: 'Search, read, edit, and organize workspace docs plus all mounted local external folders with automatic history snapshots.',
  },
  {
    id: 'archive',
    icon: 'archive',
    titleZh: '会话级计划文档沉淀',
    titleEn: 'Session-Scoped Plan Archiving',
    descZh: '首次沉淀自动列出最近常用目录与在线外部目录树供选择（支持新建子目录），同会话自动沿用且可随时换绑。',
    descEn: 'Prompts you once with recent folders and mounted directory trees, reuses the choice in-session, and supports switching anytime.',
  },
  {
    id: 'tasks',
    icon: 'tasks',
    titleZh: '待办、子清单与项目看板',
    titleEn: 'Tasks, Checklists & Projects',
    descZh: '按今日、逾期、本周或项目筛选任务，一句话单条或批量创建待办、拆分子清单、追加图片/附件、调整优先级与流转状态。',
    descEn: 'Filter by today, overdue, week, or project; batch-create tasks with checklists, images/attachments, priorities, project colors, and statuses.',
  },
  {
    id: 'schedule',
    icon: 'schedule',
    titleZh: '日程排期与时间段规划',
    titleEn: 'Schedule & Time Blocking',
    descZh: '按日期区间拉取日程安排，一句话为任务设定起止日期与具体小时时间段，即时刷新桌面日程视图。',
    descEn: 'Query calendar ranges and assign start/due dates plus hourly time blocks synced instantly across desktop views.',
  },
  {
    id: 'notes',
    icon: 'notes',
    titleZh: '灵感速记与转待办',
    titleEn: 'Quick Notes & Task Promotion',
    descZh: '按关键词或 #标签 检索历史灵感、随时记录新想法，或将指定灵感一键转为今日待办继续推进。',
    descEn: 'Search ideas by keywords or #tags, capture new notes directly, or promote any note into today’s task list.',
  },
  {
    id: 'sticky',
    icon: 'sticky',
    titleZh: '桌面便签即时弹出',
    titleEn: 'Desktop Stickies Pop-Out',
    descZh: '读写六色便签并可指定置顶与「直接弹出到桌面」，让智能体生成的提醒直接贴在你的屏幕上方。',
    descEn: 'Create or update 6-color stickies and optionally pop them straight onto your desktop pinned above fullscreen windows.',
  },
  {
    id: 'review',
    icon: 'review',
    titleZh: '多维复盘统计与受控删除',
    titleEn: 'Reviews & Two-Phase Safe Delete',
    descZh: '按日/周/月/年汇总完成率、顺延卡点与产出明细；所有删除默认强制二次确认并统一移入系统回收站或保留 3 天保护。',
    descEn: 'Summarize daily/weekly/monthly progress and blockers; deletions enforce confirmation by default and route to OS Trash.',
  },
];

const PROMPT_EXAMPLES: readonly PromptExampleItem[] = [
  {
    id: 'archive',
    tabZh: '沉淀计划',
    tabEn: 'Archive Plan',
    promptZh: '把刚才我们定稿的接口重构计划沉淀到锚点知识库里。',
    promptEn: 'Archive the finalized API refactoring plan into my Anchor knowledge base.',
    stepsZh: [
      '检测当前会话尚未选定沉淀目录，拒绝盲写并拉取「最近常用目录 + 工作区与已打开外部项目树」',
      '你回复选定目录（例如「外部项目 / docs/plans」，支持同时新建子目录）',
      '自动按规范写入 Markdown 并绑定当前会话目录，桌面端知识库即时热刷新',
    ],
    stepsEn: [
      'Detects no directory bound yet, blocks blind writes, and lists recent directories + workspace & external folder trees',
      'You pick a target folder (e.g. external repo / docs/plans, optionally creating a subfolder)',
      'Writes cleanly formatted Markdown, binds the folder to this session, and hot-reloads desktop immediately',
    ],
    resultZh: '已落盘至「外部项目 / docs/plans/接口重构计划.md」，本会话后续沉淀将自动沿用该目录。',
    resultEn: 'Saved to External Repo / docs/plans/api-refactor-plan.md and bound for subsequent archives in this session.',
  },
  {
    id: 'switchDir',
    tabZh: '沿用 / 换目录',
    tabEn: 'Reuse / Switch',
    promptZh: '把这份上线核对清单也存到锚点；下一篇调研笔记改存到「产品调研」目录。',
    promptEn: 'Save this release checklist to Anchor too; for the next research note, switch the folder to "Research".',
    stepsZh: [
      '第一篇直接沿用当前会话已绑定目录落盘，无需重复确认',
      '随后重新拉取最新目录树并切换会话绑定目标至「产品调研」',
      '多开不同项目会话并行工作时各自独立记忆目录，互不串台',
    ],
    stepsEn: [
      'Saves the first checklist directly into the already bound session directory without extra prompts',
      'Refreshes available folders and rebinds the active session target to "Research"',
      'Parallel chat sessions across different projects keep isolated folder bindings',
    ],
    resultZh: '上线清单已直接归档，当前会话后续沉淀目标已切换为「工作区 / 产品调研」。',
    resultEn: 'Checklist archived immediately; future saves in this session now target Workspace / Research.',
  },
  {
    id: 'externalEdit',
    tabZh: '跨项目改文档',
    tabEn: 'Edit External Doc',
    promptZh: '在锚点所有已打开的外部项目文件夹里搜索「鉴权令牌」，把对应章节里的超时说明改成 30 分钟。',
    promptEn: 'Search all mounted external folders in Anchor for "Auth Token" and update the timeout section to 30 minutes.',
    stepsZh: [
      '跨工作区与全部在线外部文件夹毫秒检索并定位目标文档与章节行号',
      '修改前先自动生成单篇本地历史快照，随时可做差异对比与恢复',
      '精准替换对应片段并保留原文件换行风格与编码标记，不产生整文件脏改动',
    ],
    stepsEn: [
      'Searches across workspace and all mounted external project folders to pinpoint the exact section',
      'Captures an automatic local history snapshot before editing for one-click diff & restore',
      'Applies targeted replacement while preserving original CRLF/LF and UTF-8 BOM formatting',
    ],
    resultZh: '已完成片段更新并留存历史版本，外部目录树与打开中的文档同步刷新。',
    resultEn: 'Updated the targeted snippet with a saved history snapshot and instant live reload.',
  },
  {
    id: 'tasksSchedule',
    tabZh: '待办与排期',
    tabEn: 'Tasks & Schedule',
    promptZh: '把明天发版要做的 3 件事批量建到锚点的「核心迭代」项目下，第一项设为高优并排在明早 10:00-11:30。',
    promptEn: 'Batch-create these 3 release tasks in Anchor under "Core Sprint", set the first to P1, and schedule it tomorrow 10:00-11:30.',
    stepsZh: [
      '自动匹配或创建「核心迭代」项目色标',
      '单次批量写入 3 条待办正文与子清单，为首条绑定日期与 10:00–11:30 时间段',
      '桌面待办列表、任务看板、日程时间轴与系统托盘计数实时同步更新',
    ],
    stepsEn: [
      'Matches or creates the "Core Sprint" project color category automatically',
      'Batch-writes all 3 tasks with checklists and schedules the P1 item for 10:00–11:30 tomorrow',
      'Updates desktop task list, Kanban board, calendar timeline, and system tray badge live',
    ],
    resultZh: '已新增 3 条待办并排入明日上午日程，状态栏今日计数同步刷新。',
    resultEn: 'Created 3 tasks and blocked tomorrow morning on your schedule with instant tray badge sync.',
  },
  {
    id: 'stickyNote',
    tabZh: '弹便签 / 记灵感',
    tabEn: 'Sticky & Note',
    promptZh: '在锚点建一张黄色置顶便签提醒「下午 3 点接口评审」并直接弹到桌面上，再把这段思路记到灵感里打上 #架构 标签。',
    promptEn: 'Create a pinned yellow sticky note for "3 PM API review" and pop it on my desktop, then save this idea as a note tagged #architecture.',
    stepsZh: [
      '写入黄色便签并开启置顶与桌面弹出标记，主程序即时唤出独立便签小窗',
      '同步创建带 #架构 标签的灵感条目，归入个人灵感瀑布流',
      '全过程不触碰剪贴板与屏幕截图，严格遵守本机隐私边界',
    ],
    stepsEn: [
      'Saves a yellow sticky note and pops an independent pinned floating window straight onto your desktop',
      'Creates a tagged #architecture note inside your personal quick-notes stream',
      'Clipboard history and screenshots remain strictly unreachable for privacy',
    ],
    resultZh: '独立黄色置顶便签已弹出到桌面，灵感已附带 #架构 标签归档。',
    resultEn: 'Pinned yellow sticky is now floating on your desktop and the note is archived under #architecture.',
  },
  {
    id: 'reviewDelete',
    tabZh: '复盘与安全删除',
    tabEn: 'Review & Safe Delete',
    promptZh: '帮我复盘本周在锚点里的任务完成率与顺延卡点，再把旧的「临时草稿.md」删掉。',
    promptEn: 'Summarize my weekly completion rate and delayed tasks in Anchor, then delete the old "temp-draft.md".',
    stepsZh: [
      '聚合本周已完成待办、顺延记录、新增文档与项目精力分布并输出复盘结论',
      '触发删除前进入两阶段确认：仅返回待删清单并等待你在下一轮明确回复确认',
      '经你确认后移入系统废纸篓 / 回收站（也可在设置页手动开启一键免确认）',
    ],
    stepsEn: [
      'Aggregates weekly completed tasks, rollover blockers, created docs, and project breakdown',
      'Deletion enters a two-phase gate: lists exact targets and waits for your explicit confirmation',
      'Once confirmed, moves the file to OS Trash (or supports one-step delete if you toggle off confirmation)',
    ],
    resultZh: '本周复盘已生成；删除操作已列出明细等待确认，绝不越权静默删文件。',
    resultEn: 'Weekly review ready; deletion awaits your explicit approval before moving to OS Trash.',
  },
];

/** 按能力类型返回对应的 Phosphor 线性图标 */
function renderCapabilityIcon(kind: McpCapabilityItem['icon']) {
  const iconStyle = { color: 'var(--accent)' };
  if (kind === 'docs') return <FolderOpen size={18} weight="duotone" style={iconStyle} />;
  if (kind === 'archive') return <BookOpenText size={18} weight="duotone" style={iconStyle} />;
  if (kind === 'tasks') return <CheckSquare size={18} weight="duotone" style={iconStyle} />;
  if (kind === 'schedule') return <CalendarBlank size={18} weight="duotone" style={iconStyle} />;
  if (kind === 'notes') return <Lightbulb size={18} weight="duotone" style={iconStyle} />;
  if (kind === 'sticky') return <PushPin size={18} weight="duotone" style={iconStyle} />;
  return <ChartBar size={18} weight="duotone" style={iconStyle} />;
}

/**
 * 官网「智能体本地接入（MCP）」专属展示区：
 * 直观呈现 7 大开放能力、安全护栏与 6 组可切换可复制的真实自然语言指令示例。
 */
export function AgentMcpShowcase({ lang }: AgentMcpShowcaseProps) {
  const reduceMotion = useReducedMotion();
  const [activeScenarioId, setActiveScenarioId] = useState<PromptScenarioId>('archive');
  const [copiedId, setCopiedId] = useState<PromptScenarioId | null>(null);
  const zh = lang === 'zh';

  const activeScenario =
    PROMPT_EXAMPLES.find((item) => item.id === activeScenarioId) ?? PROMPT_EXAMPLES[0];

  /** 复制当前场景的自然语言示例指令到剪贴板 */
  const handleCopyPrompt = async (item: PromptExampleItem) => {
    const text = zh ? item.promptZh : item.promptEn;
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        ok = false;
      }
    }
    if (ok) {
      setCopiedId(item.id);
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === item.id ? null : cur));
      }, 1800);
    }
  };

  return (
    <section id="agent-mcp" className="relative py-20 sm:py-28">
      <div className="mx-auto max-w-[1320px] px-4 sm:px-6 lg:px-8">
        {/* 标题与支持客户端条 */}
        <motion.div
          initial={reduceMotion ? false : { opacity: 0, y: 18 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.25 }}
          transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
          className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between"
        >
          <div className="max-w-[700px]">
            <div
              className="inline-flex items-center gap-2 rounded-full border px-3 py-1 text-[12px] font-semibold"
              style={{
                background: 'var(--accent-soft)',
                borderColor: 'color-mix(in srgb, var(--accent) 32%, transparent)',
                color: 'var(--accent)',
              }}
            >
              <PlugsConnected size={14} weight="duotone" />
              <span>{zh ? '本地智能体协议（MCP）中枢' : 'Built-in Local MCP Agent Hub'}</span>
            </div>
            <h2
              className="mt-3.5 text-[30px] font-bold tracking-[-0.03em] leading-[1.15] sm:text-[42px]"
              style={{ color: 'var(--text-1)' }}
            >
              {zh
                ? '把所有外部智能体，收束到你自己的本地知识库与工作台'
                : 'Connect any AI agent directly to your local workspace'}
            </h2>
            <p className="mt-3.5 text-[15.5px] leading-[1.68]" style={{ color: 'var(--text-2)' }}>
              {zh
                ? '桌面端开启即提供仅限本机访问的 MCP 服务，退出自动停服。无需安装额外技能说明，复制配置一步即连八大前沿智能体客户端，一句话沉淀计划文档、管理待办排期、弹出桌面便签并集中掌控全部已打开的外部项目文档。'
                : 'Runs locally on loopback only while Anchor Desktop is open. Copy one config snippet to connect 8 frontier AI clients—archive plans with folder selection, manage tasks and schedules, pop desktop stickies, and control mounted project folders.'}
            </p>
          </div>

          <div className="flex flex-wrap gap-1.5 lg:max-w-[420px] lg:justify-end">
            {SUPPORTED_CLIENTS.map((client) => (
              <span
                key={client}
                className="rounded-full border px-2.5 py-1 font-mono text-[11.5px] font-medium"
                style={{
                  background: 'var(--bg-subtle)',
                  borderColor: 'var(--hairline-soft)',
                  color: 'var(--text-2)',
                }}
              >
                {client}
              </span>
            ))}
          </div>
        </motion.div>

        {/* 主体双栏：左 7 大开放能力 + 安全护栏 / 右 交互式自然语言指令示例 */}
        <div className="mt-10 grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* 左栏（7 列）：能力清单与安全边界 */}
          <motion.div
            initial={reduceMotion ? false : { opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, amount: 0.15 }}
            transition={{ duration: 0.5 }}
            className="flex flex-col gap-4 lg:col-span-7"
          >
            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
              {MCP_CAPABILITIES.map((cap, idx) => (
                <div
                  key={cap.id}
                  className={`site-card rounded-[18px] p-4.5 ${
                    idx === MCP_CAPABILITIES.length - 1 ? 'sm:col-span-2' : ''
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <span
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px]"
                      style={{ background: 'var(--accent-soft)' }}
                    >
                      {renderCapabilityIcon(cap.icon)}
                    </span>
                    <h3 className="text-[14.5px] font-semibold leading-snug" style={{ color: 'var(--text-1)' }}>
                      {zh ? cap.titleZh : cap.titleEn}
                    </h3>
                  </div>
                  <p className="mt-2.5 text-[13px] leading-[1.6]" style={{ color: 'var(--text-2)' }}>
                    {zh ? cap.descZh : cap.descEn}
                  </p>
                </div>
              ))}
            </div>

            {/* 三项安全与隐私护栏 */}
            <div
              className="grid grid-cols-1 gap-2.5 rounded-[18px] border p-4 sm:grid-cols-3"
              style={{
                background: 'var(--bg-subtle)',
                borderColor: 'var(--hairline-soft)',
              }}
            >
              <div className="flex items-start gap-2 text-[12px] leading-[1.55]">
                <LockKey size={16} weight="duotone" className="mt-0.5 shrink-0" style={{ color: 'var(--accent)' }} />
                <span style={{ color: 'var(--text-2)' }}>
                  {zh ? '仅限本机回环访问，配独立访问令牌，退出即停' : 'Loopback-only with private token; stops on quit'}
                </span>
              </div>
              <div className="flex items-start gap-2 text-[12px] leading-[1.55]">
                <Trash size={16} weight="duotone" className="mt-0.5 shrink-0" style={{ color: 'var(--status-green)' }} />
                <span style={{ color: 'var(--text-2)' }}>
                  {zh ? '删除默认强制二次确认，支持免确认开关与回收站兜底' : 'Two-phase delete confirmation + OS Trash safety'}
                </span>
              </div>
              <div className="flex items-start gap-2 text-[12px] leading-[1.55]">
                <ShieldCheck size={16} weight="duotone" className="mt-0.5 shrink-0" style={{ color: 'var(--status-orange)' }} />
                <span style={{ color: 'var(--text-2)' }}>
                  {zh ? '严格隔离隐私，不向智能体暴露剪贴板与截图' : 'Clipboard history & screenshots stay strictly private'}
                </span>
              </div>
            </div>
          </motion.div>

          {/* 右栏（5 列）：交互式自然语言指令示例剧场 */}
          <motion.div
            initial={reduceMotion ? false : { opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, amount: 0.15 }}
            transition={{ duration: 0.5, delay: 0.06 }}
            className="lg:col-span-5"
          >
            <SpecularCard className="site-glass-shell flex h-full flex-col justify-between rounded-[22px] border p-5 sm:p-6">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <TerminalWindow size={19} weight="duotone" style={{ color: 'var(--accent)' }} />
                    <h3 className="text-[17px] font-semibold" style={{ color: 'var(--text-1)' }}>
                      {zh ? '常用自然语言指令示例' : 'Natural Language Prompt Examples'}
                    </h3>
                  </div>
                  <span
                    className="rounded-full px-2.5 py-0.5 font-mono text-[10.5px] font-semibold"
                    style={{ background: 'var(--status-green-soft)', color: 'var(--status-green)' }}
                  >
                    {zh ? '一步即连' : '1-Step Setup'}
                  </span>
                </div>

                {/* 场景切换胶囊 */}
                <div className="mt-4 flex flex-wrap gap-1.5">
                  {PROMPT_EXAMPLES.map((item) => {
                    const active = item.id === activeScenario.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setActiveScenarioId(item.id)}
                        className="rounded-full border px-3 py-1 text-[12px] font-semibold transition-all cursor-pointer"
                        style={{
                          background: active ? 'var(--accent)' : 'var(--bg-subtle)',
                          borderColor: active ? 'var(--accent)' : 'var(--hairline-soft)',
                          color: active ? 'var(--accent-ink)' : 'var(--text-2)',
                        }}
                      >
                        {zh ? item.tabZh : item.tabEn}
                      </button>
                    );
                  })}
                </div>

                {/* 用户指令卡片 */}
                <div
                  className="mt-4 rounded-[16px] border p-4"
                  style={{
                    background: 'var(--bg-card-solid)',
                    borderColor: 'color-mix(in srgb, var(--accent) 32%, var(--hairline))',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold tracking-wide" style={{ color: 'var(--accent)' }}>
                      {zh ? '你可以直接这样对智能体说' : 'Prompt to your AI agent'}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopyPrompt(activeScenario)}
                      className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors cursor-pointer hover:bg-[var(--bg-subtle-hover)]"
                      style={{
                        background: 'var(--bg-subtle)',
                        borderColor: 'var(--hairline-soft)',
                        color: copiedId === activeScenario.id ? 'var(--status-green)' : 'var(--text-2)',
                      }}
                    >
                      {copiedId === activeScenario.id ? (
                        <>
                          <Check size={12} weight="bold" />
                          <span>{zh ? '已复制' : 'Copied'}</span>
                        </>
                      ) : (
                        <>
                          <Copy size={12} />
                          <span>{zh ? '复制示例' : 'Copy'}</span>
                        </>
                      )}
                    </button>
                  </div>
                  <p className="mt-2.5 text-[14.5px] font-medium leading-[1.65]" style={{ color: 'var(--text-1)' }}>
                    “{zh ? activeScenario.promptZh : activeScenario.promptEn}”
                  </p>
                </div>

                {/* 执行步骤链路 */}
                <div className="mt-4 space-y-2.5">
                  <div className="text-[11.5px] font-semibold" style={{ color: 'var(--text-3)' }}>
                    {zh ? '锚点自动协同流程' : 'How Anchor executes it'}
                  </div>
                  {(zh ? activeScenario.stepsZh : activeScenario.stepsEn).map((stepText, idx) => (
                    <div
                      key={idx}
                      className="flex items-start gap-2.5 rounded-[12px] border px-3 py-2.5 text-[12.5px] leading-[1.55]"
                      style={{
                        background: 'var(--bg-canvas-elevated)',
                        borderColor: 'var(--hairline-soft)',
                        color: 'var(--text-2)',
                      }}
                    >
                      <span
                        className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-[10.5px] font-bold"
                        style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                      >
                        {idx + 1}
                      </span>
                      <span>{stepText}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* 结果与配置指引 */}
              <div className="mt-4 space-y-3">
                <div
                  className="flex items-start gap-2 rounded-[12px] px-3.5 py-2.5 text-[12.5px] leading-[1.55]"
                  style={{ background: 'var(--status-green-soft)', color: 'var(--status-green)' }}
                >
                  <ArrowRight size={15} weight="bold" className="mt-0.5 shrink-0" />
                  <span className="font-medium">
                    {zh ? activeScenario.resultZh : activeScenario.resultEn}
                  </span>
                </div>
                <p className="text-[12px] leading-[1.55]" style={{ color: 'var(--text-3)' }}>
                  {zh
                    ? '打开桌面端「设置与数据 → 智能体接入」开启开关并复制对应客户端配置即可使用，无需额外安装技能文件。'
                    : 'Enable in Settings & Data → Agent Hub and paste one config snippet into your AI client—no extra skill files required.'}
                </p>
              </div>
            </SpecularCard>
          </motion.div>
        </div>
      </div>
    </section>
  );
}
