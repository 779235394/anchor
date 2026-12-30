import { useState, type MouseEvent } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import {
  BookOpenText,
  Camera,
  Check,
  CheckCircle,
  ClipboardText,
  ClockCounterClockwise,
  Command,
  Crop,
  FolderOpen,
  Image,
  Keyboard,
  MagnifyingGlass,
  Moon,
  Palette,
  PencilSimple,
  PushPin,
  ShieldCheck,
  Star,
  Sun,
  Trash,
} from '@phosphor-icons/react';
import type { AccentKey, Lang, SiteCopy, ThemeMode } from '@/i18n/copy';
import { SpecularCard } from './SpecularCard';

interface FeatureBentoProps {
  copy: SiteCopy;
  lang: Lang;
  theme: ThemeMode;
  accent: AccentKey;
  onToggleTheme: (event?: MouseEvent<HTMLButtonElement>) => void;
  onSelectAccent: (accent: AccentKey) => void;
  primaryCtaLabel: string;
}

const ACCENT_SWATCHES: Array<{ key: AccentKey; color: string }> = [
  { key: 'brass', color: '#D2AA6B' },
  { key: 'blue', color: '#4A9BFF' },
  { key: 'chart', color: '#70B9DC' },
  { key: 'green', color: '#4ECA90' },
  { key: 'graphite', color: '#C0C8D0' },
];

type ShotStageKey = 'window' | 'annotate' | 'translate' | 'pin';
type MdLensKey = 'read' | 'edit' | 'source' | 'split';

/** 返回截图演示四阶段对应的中文/英文说明文本 */
function resolveShotStageCopy(stage: ShotStageKey, lang: Lang): string {
  if (stage === 'window') {
    return lang === 'zh'
      ? '零编码冻结当前屏幕并高亮鼠标所在窗口；单击锁定、双击复制，拖动进入自由框选。'
      : 'Zero-encode RGBA capture highlights the window under your cursor. Click to lock, double-click to copy, or drag to crop.';
  }
  if (stage === 'annotate') {
    return lang === 'zh'
      ? '支持 8× 像素放大镜按 C 取色、3 档画笔马赛克与可二次编辑文字标注；标注后在选区空白处双击即可直接确认复制。'
      : '8× pixel magnifier with C color pick, 3-size brush mosaic, and re-editable text; double-click empty space inside selection anytime to confirm & copy.';
  }
  if (stage === 'translate') {
    return lang === 'zh'
      ? '内置原生离线 OCR 原图划选复制与 9 语种离线原位覆盖翻译，智能取色平滑盖住原文且不截断长段落。'
      : 'Native offline OCR text selection plus 9-language offline overlay translation with background color matching and zero truncation.';
  }
  return lang === 'zh'
    ? '贴图悬浮于全屏应用之上且锁定宽高比，支持 25%–400% 滚轮缩放、4 档透明度并自动存入剪贴板历史。'
    : 'Floats above fullscreen apps with aspect-ratio lock, 25%–400% wheel zoom, 4 opacity presets, and clipboard history sync.';
}

/** 返回截图演示四阶段顶部徽章文字 */
function resolveShotBadge(stage: ShotStageKey, lang: Lang): string {
  if (stage === 'window') return 'Anchor · 1440 × 900';
  if (stage === 'annotate') {
    return lang === 'zh' ? '矩形 · 箭头 · 马赛克 · 文字 · 撤销' : 'Rect · Arrow · Mosaic · Text · Undo';
  }
  if (stage === 'translate') {
    return lang === 'zh' ? 'O 离线提字 · L 九语种原位翻译' : 'O Offline OCR · L 9-Lang Overlay';
  }
  return lang === 'zh' ? '跨全屏等比贴图 · 125%' : 'Aspect-Locked Pin · 125%';
}

const SEARCH_CORPUS = [
  { id: 's0', kindZh: '外部目录', kindEn: 'External', zh: 'product-docs / release-plan-v2.md', en: 'product-docs / release-plan-v2.md' },
  { id: 's1', kindZh: '日程排期', kindEn: 'Schedule', zh: '十二月迭代排期与农历视图', en: 'December sprint calendar & lunar view' },
  { id: 's2', kindZh: '知识库', kindEn: 'Docs', zh: '十一套古典诗意主题与知识星球图谱指南.md', en: '11 poetic themes & knowledge planet guide.md' },
  { id: 's3', kindZh: 'PDF', kindEn: 'PDF', zh: '产品架构评审与接口规范手册.pdf', en: 'Architecture review & API specification.pdf' },
  { id: 's4', kindZh: '待办', kindEn: 'Task', zh: '核查 Git 同步记录级 LWW 合并用例', en: 'Verify Git record-level LWW merge suite' },
];

const CLOTHESLINE_DEMO_CARDS = [
  {
    id: 'c1',
    kind: 'image' as const,
    titleZh: '报销发票二维码',
    titleEn: 'Invoice QR Code',
    subZh: '图片 · 刚刚 · Anchor 截图',
    subEn: 'Image · Just now · Anchor',
    meta: '1280 × 720',
    banner: '#2563EB',
    favorite: true,
    tilt: -3.2,
    dropY: 8,
  },
  {
    id: 'c2',
    kind: 'color' as const,
    titleZh: '界面主色值',
    titleEn: 'Primary Accent',
    subZh: '色值 · 2 分钟前 · Figma',
    subEn: 'Color · 2m ago · Figma',
    meta: '#C9A063',
    banner: '#9A7330',
    favorite: false,
    tilt: 0,
    dropY: 16,
  },
  {
    id: 'c3',
    kind: 'text' as const,
    titleZh: '订单查询 API',
    titleEn: 'Orders Query API',
    subZh: '文本 · 5 分钟前 · IDEA',
    subEn: 'Text · 5m ago · IDEA',
    meta: 'GET /v2/orders?status=paid',
    banner: '#E11D48',
    favorite: true,
    tilt: 3.2,
    dropY: 8,
  },
];

export function FeatureBento({
  copy,
  lang,
  theme,
  accent,
  onToggleTheme,
  onSelectAccent,
  primaryCtaLabel,
}: FeatureBentoProps) {
  const reduceMotion = useReducedMotion();
  const [query, setQuery] = useState('');
  const [clipQuery, setClipQuery] = useState('');
  const [shotStage, setShotStage] = useState<ShotStageKey>('translate');
  const [compareOriginal, setCompareOriginal] = useState(false);
  const [mdLens, setMdLens] = useState<MdLensKey>('split');
  const [folderTab, setFolderTab] = useState<'external' | 'workspace'>('external');
  const [pasted, setPasted] = useState(false);
  const [snapshotVerified, setSnapshotVerified] = useState(false);

  const filtered = SEARCH_CORPUS.filter((item) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return `${item.zh} ${item.en} ${item.kindZh} ${item.kindEn}`.toLowerCase().includes(q);
  });

  const filteredClips = CLOTHESLINE_DEMO_CARDS.filter((c) => {
    const q = clipQuery.trim().toLowerCase();
    if (!q) return true;
    return `${c.titleZh} ${c.titleEn} ${c.subZh} ${c.subEn} ${c.meta}`.toLowerCase().includes(q);
  });

  const bannerArt =
    theme === 'dark'
      ? `${import.meta.env.BASE_URL}images/hero-dark.webp`
      : `${import.meta.env.BASE_URL}images/hero-light.webp`;

  let compareBtnLabel = lang === 'zh' ? '按住对比原文' : 'Hold for Original';
  if (compareOriginal) {
    compareBtnLabel = lang === 'zh' ? '正在对比英文原图' : 'Showing Original';
  }

  let translatePreviewText = resolveShotStageCopy('translate', lang);
  if (compareOriginal) {
    translatePreviewText =
      'Translate nine languages in-place offline with smart background matching and zero truncation.';
  } else if (lang === 'zh') {
    translatePreviewText =
      '支持 9 种常用语言本机离线原位互译，智能取色平滑覆盖原文，长段落译文完整展示零截断。';
  }

  return (
    <section id="highlights" className="relative py-20 sm:py-28">
      <div className="mx-auto max-w-[1320px] px-4 sm:px-6 lg:px-8">
        <motion.div
          initial={reduceMotion ? false : { opacity: 0, y: 18 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.35 }}
          transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
          className="max-w-[660px]"
        >
          <h2
            className="text-[30px] font-bold tracking-[-0.03em] leading-[1.15] sm:text-[42px]"
            style={{ color: 'var(--text-1)' }}
          >
            {copy.bento.heading}
          </h2>
          <p className="mt-3.5 text-[15.5px] leading-[1.65]" style={{ color: 'var(--text-2)' }}>
            {copy.bento.subtext}
          </p>
        </motion.div>

        {/* Flagship Row (7+5): Seamless Markdown & Knowledge Planet + Direct Multi-Folder */}
        <div className="mt-10 grid grid-cols-1 gap-5 lg:grid-cols-12">
          <motion.div
            initial={reduceMotion ? false : { opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, amount: 0.2 }}
            transition={{ duration: 0.48 }}
            className="lg:col-span-7"
          >
            <SpecularCard className="site-glass-shell flex h-full flex-col justify-between rounded-[22px] border p-6">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <BookOpenText size={20} weight="duotone" style={{ color: 'var(--accent)' }} />
                    <h3 className="text-[18px] font-semibold" style={{ color: 'var(--text-1)' }}>
                      {copy.bento.markdownTitle}
                    </h3>
                  </div>
                  <div className="flex items-center gap-1 rounded-full border p-1 text-[11.5px]" style={{ background: 'var(--bg-subtle)', borderColor: 'var(--hairline-soft)' }}>
                    {(
                      [
                        { id: 'read', zh: '阅读', en: 'Read' },
                        { id: 'edit', zh: '编辑', en: 'Edit' },
                        { id: 'source', zh: '源码', en: 'Source' },
                        { id: 'split', zh: '分屏', en: 'Split' },
                      ] as const
                    ).map((mode) => {
                      const active = mdLens === mode.id;
                      return (
                        <button
                          key={mode.id}
                          type="button"
                          onClick={() => setMdLens(mode.id)}
                          className="rounded-full px-2.5 py-0.5 font-semibold transition-colors"
                          style={{
                            background: active ? 'var(--accent)' : 'transparent',
                            color: active ? 'var(--accent-ink)' : 'var(--text-2)',
                          }}
                        >
                          {lang === 'zh' ? mode.zh : mode.en}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <p className="mt-2 text-[14px] leading-[1.6]" style={{ color: 'var(--text-2)' }}>
                  {copy.bento.markdownDesc}
                </p>
              </div>

              <div className="site-card mt-4 grid grid-cols-1 gap-3 rounded-[16px] p-4 sm:grid-cols-2">
                {(mdLens === 'source' || mdLens === 'split') && (
                  <div
                    className={mdLens === 'source' ? 'rounded-[12px] border p-3.5 font-mono text-[11.5px] leading-[1.7] sm:col-span-2' : 'rounded-[12px] border p-3.5 font-mono text-[11.5px] leading-[1.7]'}
                    style={{ background: 'var(--bg-canvas-elevated)', borderColor: 'var(--hairline-soft)', color: 'var(--text-2)' }}
                  >
                    <div style={{ color: 'var(--accent)' }}># {lang === 'zh' ? 'Markdown 长文写作引擎' : 'Markdown Writing Engine'}</div>
                    <div>&gt; [!TIP] {lang === 'zh' ? '支持 Typora 快捷键与斜杠菜单' : 'Typora shortcuts & slash menu'}</div>
                    <div>$$e^{'{i\\pi}'} + 1 = 0$$</div>
                    <div>```mermaid → graph LR; A--&gt;B; ```</div>
                  </div>
                )}

                {(mdLens === 'read' || mdLens === 'edit' || mdLens === 'split') && (
                  <div
                    className={mdLens === 'split' ? 'rounded-[12px] border p-3.5 text-[12.5px] leading-[1.65]' : 'rounded-[12px] border p-3.5 text-[12.5px] leading-[1.65] sm:col-span-2'}
                    style={{ background: 'var(--bg-card-solid)', borderColor: 'var(--hairline-soft)' }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <strong style={{ color: 'var(--text-1)' }}>
                        {lang === 'zh' ? 'Markdown 长文写作引擎' : 'Markdown Writing Engine'}
                      </strong>
                      {mdLens === 'edit' && (
                        <span className="rounded px-2 py-0.5 font-mono text-[10.5px]" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>
                          B / I / H2 / /slash
                        </span>
                      )}
                    </div>
                    <div
                      className="mt-2 rounded-r-md border-l-2 px-2.5 py-1.5 text-[11.5px]"
                      style={{ borderColor: 'var(--status-green)', background: 'var(--status-green-soft)', color: 'var(--text-1)' }}
                    >
                      {lang === 'zh' ? 'KaTeX 公式、Mermaid 图表、40 门语言高亮与 A4 矢量 PDF 导出' : 'KaTeX math, Mermaid diagrams, 40-lang code & A4 vector PDF export'}
                    </div>
                    <div className="mt-2.5 flex flex-wrap gap-1.5 text-[11px]" style={{ color: 'var(--text-3)' }}>
                      <span className="rounded-full px-2 py-0.5" style={{ background: 'var(--bg-subtle)' }}>
                        {lang === 'zh' ? '知识星球图谱' : 'Planet Graph'}
                      </span>
                      <span className="rounded-full px-2 py-0.5" style={{ background: 'var(--bg-subtle)' }}>
                        {lang === 'zh' ? '11 套诗境排版' : '11 Poetic Themes'}
                      </span>
                      <span className="rounded-full px-2 py-0.5" style={{ background: 'var(--bg-subtle)' }}>A4 PDF</span>
                      <span className="rounded-full px-2 py-0.5" style={{ background: 'var(--bg-subtle)' }}>HTML</span>
                      <span className="rounded-full px-2 py-0.5" style={{ background: 'var(--bg-subtle)' }}>2× PNG</span>
                    </div>
                  </div>
                )}
              </div>
            </SpecularCard>
          </motion.div>

          <motion.div
            initial={reduceMotion ? false : { opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, amount: 0.2 }}
            transition={{ duration: 0.48, delay: 0.06 }}
            className="site-card flex flex-col justify-between rounded-[22px] p-6 lg:col-span-5"
          >
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <FolderOpen size={20} weight="duotone" style={{ color: 'var(--accent)' }} />
                  <h3 className="text-[18px] font-semibold" style={{ color: 'var(--text-1)' }}>
                    {copy.bento.multiFolderTitle}
                  </h3>
                </div>
                <div className="flex items-center gap-1">
                  <kbd className="site-kbd">⌘</kbd>
                  <kbd className="site-kbd">⇧</kbd>
                  <kbd className="site-kbd">O</kbd>
                </div>
              </div>
              <p className="mt-2 text-[14px] leading-[1.6]" style={{ color: 'var(--text-2)' }}>
                {copy.bento.multiFolderDesc}
              </p>
            </div>

            <div className="mt-4 space-y-2.5">
              <div className="grid grid-cols-2 gap-1.5 rounded-[12px] p-1" style={{ background: 'var(--bg-subtle)' }}>
                <button
                  type="button"
                  onClick={() => setFolderTab('external')}
                  className="rounded-[9px] px-2.5 py-1.5 text-[12px] font-semibold transition-all"
                  style={{
                    background: folderTab === 'external' ? 'var(--accent)' : 'transparent',
                    color: folderTab === 'external' ? 'var(--accent-ink)' : 'var(--text-2)',
                  }}
                >
                  {lang === 'zh' ? '外部目录 product-docs' : 'External product-docs'}
                </button>
                <button
                  type="button"
                  onClick={() => setFolderTab('workspace')}
                  className="rounded-[9px] px-2.5 py-1.5 text-[12px] font-semibold transition-all"
                  style={{
                    background: folderTab === 'workspace' ? 'var(--accent)' : 'transparent',
                    color: folderTab === 'workspace' ? 'var(--accent-ink)' : 'var(--text-2)',
                  }}
                >
                  {lang === 'zh' ? '工作区知识库' : 'Workspace Docs'}
                </button>
              </div>

              <div className="rounded-[14px] border p-3.5 text-[12.5px] leading-[1.65]" style={{ background: 'var(--bg-canvas-elevated)', borderColor: 'var(--hairline-soft)' }}>
                {folderTab === 'external' ? (
                  <>
                    <div className="flex items-center justify-between font-mono text-[11.5px]" style={{ color: 'var(--accent)' }}>
                      <span>~/Projects/product-docs/release-plan-v2.md</span>
                      <span style={{ color: 'var(--status-green)' }}>{lang === 'zh' ? '原地读写' : 'In-Place'}</span>
                    </div>
                    <p className="mt-1.5" style={{ color: 'var(--text-2)' }}>
                      {lang === 'zh'
                        ? '外部切分支自动热刷新，图片存入同名 .assets/ 且保留原 CRLF / BOM，绝不污染工作区 Git。'
                        : 'Hot-reloads across Git branches, stores images in sibling .assets/, and preserves CRLF/BOM.'}
                    </p>
                  </>
                ) : (
                  <>
                    <div className="flex items-center justify-between font-mono text-[11.5px]" style={{ color: 'var(--accent)' }}>
                      <span>docs/架构评审手册.pdf</span>
                      <span style={{ color: 'var(--status-sky)' }}>{lang === 'zh' ? '双栏对照' : 'PDF Split'}</span>
                    </div>
                    <p className="mt-1.5" style={{ color: 'var(--text-2)' }}>
                      {lang === 'zh'
                        ? '与外部项目文档并列展示，边读离线高清 PDF 边写 Markdown 方案，支持引用直达。'
                        : 'Read offline PDFs side by side with external Markdown drafts using fuzzy document links.'}
                    </p>
                  </>
                )}
                <div className="mt-2.5 flex items-center gap-1.5 text-[11.5px] font-medium" style={{ color: 'var(--status-green)' }}>
                  <Trash size={14} weight="duotone" />
                  <span>{lang === 'zh' ? '所有删除均移入系统废纸篓 / 回收站，误删可一键撤销' : 'All deletes move safely to OS Trash / Recycle Bin'}</span>
                </div>
              </div>
            </div>
          </motion.div>

          {/* Cell 1 (7 cols): Live Interactive Spotlight Search */}
          <motion.div
            initial={reduceMotion ? false : { opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, amount: 0.25 }}
            transition={{ duration: 0.48 }}
            className="lg:col-span-7"
          >
            <SpecularCard className="site-glass-shell h-full rounded-[22px] border p-6">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Command size={20} weight="duotone" style={{ color: 'var(--accent)' }} />
                <h3 className="text-[18px] font-semibold" style={{ color: 'var(--text-1)' }}>
                  {copy.bento.spotlightTitle}
                </h3>
              </div>
              <div className="flex items-center gap-1">
                <kbd className="site-kbd">⌘</kbd>
                <kbd className="site-kbd">K</kbd>
              </div>
            </div>
            <p className="mt-2 text-[14px] leading-[1.6]" style={{ color: 'var(--text-2)' }}>
              {copy.bento.spotlightDesc}
            </p>

            <div className="site-card mt-4 overflow-hidden rounded-[14px]">
              <div
                className="flex items-center gap-2.5 border-b px-3.5 py-2.5"
                style={{ borderColor: 'var(--hairline-soft)' }}
              >
                <MagnifyingGlass size={16} style={{ color: 'var(--text-3)' }} />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={copy.bento.spotlightPlaceholder}
                  aria-label={copy.bento.spotlightTitle}
                  className="w-full bg-transparent text-[13.5px] outline-none placeholder:text-[var(--text-3)]"
                  style={{ color: 'var(--text-1)' }}
                />
              </div>

              <div className="divide-y" style={{ borderColor: 'var(--hairline-soft)' }}>
                {filtered.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-[13px]"
                  >
                    <span className="truncate font-medium" style={{ color: 'var(--text-1)' }}>
                      {lang === 'zh' ? item.zh : item.en}
                    </span>
                    <span
                      className="shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium"
                      style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                    >
                      {lang === 'zh' ? item.kindZh : item.kindEn}
                    </span>
                  </div>
                ))}
                {filtered.length === 0 && (
                  <div className="px-3.5 py-4 text-[13px]" style={{ color: 'var(--text-3)' }}>
                    {lang === 'zh' ? '未匹配到演示条目，试试清空关键词' : 'No demo matches, try clearing query'}
                  </div>
                )}
              </div>
            </div>
            </SpecularCard>
          </motion.div>

          {/* Cell 2 (5 cols): Live 5-Accent Switcher */}
          <motion.div
            initial={reduceMotion ? false : { opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, amount: 0.25 }}
            transition={{ duration: 0.48, delay: 0.06 }}
            className="relative flex flex-col justify-between overflow-hidden rounded-[22px] border p-6 lg:col-span-5"
            style={{
              background:
                'radial-gradient(circle at 85% 15%, var(--accent-soft), transparent 65%), var(--bg-card)',
              borderColor: 'color-mix(in srgb, var(--accent) 26%, var(--hairline))',
              boxShadow: 'var(--shadow-card)',
            }}
          >
            <div>
              <div className="flex items-center gap-2.5">
                <Palette size={20} weight="duotone" style={{ color: 'var(--accent)' }} />
                <h3 className="text-[18px] font-semibold" style={{ color: 'var(--text-1)' }}>
                  {copy.bento.accentTitle}
                </h3>
              </div>
              <p className="mt-2 text-[14px] leading-[1.6]" style={{ color: 'var(--text-2)' }}>
                {copy.bento.accentDesc}
              </p>
            </div>

            <div className="mt-6 space-y-4">
              <div className="grid grid-cols-2 gap-1.5 rounded-[12px] p-1" style={{ background: 'var(--bg-subtle)' }}>
                <button
                  type="button"
                  onClick={(e) => {
                    if (theme !== 'dark') onToggleTheme(e);
                  }}
                  className="flex items-center justify-center gap-1.5 rounded-[9px] px-3 py-1.5 text-[12.5px] font-semibold transition-all"
                  style={{
                    background: theme === 'dark' ? 'var(--accent)' : 'transparent',
                    color: theme === 'dark' ? 'var(--accent-ink)' : 'var(--text-2)',
                  }}
                >
                  <Moon size={14} weight="duotone" />
                  <span>{lang === 'zh' ? '深色模式' : 'Dark Mode'}</span>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    if (theme !== 'light') onToggleTheme(e);
                  }}
                  className="flex items-center justify-center gap-1.5 rounded-[9px] px-3 py-1.5 text-[12.5px] font-semibold transition-all"
                  style={{
                    background: theme === 'light' ? 'var(--accent)' : 'transparent',
                    color: theme === 'light' ? 'var(--accent-ink)' : 'var(--text-2)',
                  }}
                >
                  <Sun size={14} weight="duotone" />
                  <span>{lang === 'zh' ? '浅色模式' : 'Light Mode'}</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                {ACCENT_SWATCHES.map((sw) => {
                  const active = accent === sw.key;
                  return (
                    <button
                      key={sw.key}
                      type="button"
                      onClick={() => onSelectAccent(sw.key)}
                      aria-label={copy.bento.accentNames[sw.key]}
                      title={copy.bento.accentNames[sw.key]}
                      className="flex h-10 w-10 items-center justify-center rounded-full border transition-transform hover:scale-105"
                      style={{
                        background: sw.color,
                        borderColor: active ? 'var(--text-1)' : 'transparent',
                        boxShadow: active ? `0 0 0 3px color-mix(in srgb, ${sw.color} 35%, transparent)` : 'none',
                      }}
                    >
                      {active && <Check size={16} weight="bold" color="#111820" />}
                    </button>
                  );
                })}
              </div>

              <p className="text-[12px]" style={{ color: 'var(--text-3)' }}>
                {lang === 'zh'
                  ? '桌面端内置 11 套古典诗意主题（侧栏左下角随时速切）；此处实时预览深浅模式与 5 档海月强调色'
                  : '11 classical poetic themes on desktop (switchable from bottom-left dock); live dark/light & 5-accent preview here'}
              </p>
            </div>
          </motion.div>

          {/* v1.1.0 Featured Row (7+5): Top Clothesline Clipboard + Instant Smart Window Screenshot */}
          <motion.div
            initial={reduceMotion ? false : { opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, amount: 0.2 }}
            transition={{ duration: 0.48 }}
            className="lg:col-span-7"
          >
            <SpecularCard className="site-glass-shell flex h-full flex-col justify-between rounded-[22px] border p-6">
              <div>
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <ClipboardText size={20} weight="duotone" style={{ color: 'var(--accent)' }} />
                    <h3 className="text-[18px] font-semibold" style={{ color: 'var(--text-1)' }}>
                      {copy.bento.clotheslineTitle}
                    </h3>
                  </div>
                  <div className="flex items-center gap-1">
                    <kbd className="site-kbd">⌥</kbd>
                    <kbd className="site-kbd">V</kbd>
                  </div>
                </div>
                <p className="mt-2 text-[14px] leading-[1.6]" style={{ color: 'var(--text-2)' }}>
                  {copy.bento.clotheslineDesc}
                </p>
              </div>

              {/* Miniature Interactive Catenary Clothesline Demo */}
              <div
                className="site-card relative mt-4 overflow-hidden rounded-[16px] px-4 pt-3 pb-4"
                style={{
                  background:
                    theme === 'dark'
                      ? 'linear-gradient(180deg, rgba(15,23,42,0.58) 0%, rgba(15,23,42,0.22) 100%)'
                      : 'linear-gradient(180deg, rgba(226,232,240,0.45) 0%, rgba(255,255,255,0.65) 100%)',
                }}
              >
                {/* Mini Search Capsule */}
                <div className="mx-auto mb-3 flex max-w-[340px] items-center gap-2 rounded-full border px-3 py-1 text-[12px]" style={{ background: 'var(--bg-card-solid)', borderColor: 'var(--hairline)' }}>
                  <MagnifyingGlass size={13} style={{ color: 'var(--text-3)' }} />
                  <input
                    type="text"
                    value={clipQuery}
                    onChange={(e) => setClipQuery(e.target.value)}
                    placeholder={copy.bento.clotheslinePlaceholder}
                    aria-label={copy.bento.clotheslineTitle}
                    className="w-full bg-transparent text-[12px] outline-none placeholder:text-[var(--text-3)]"
                    style={{ color: 'var(--text-1)' }}
                  />
                  <span className="shrink-0 text-[10.5px]" style={{ color: 'var(--text-3)' }}>
                    <PencilSimple size={12} />
                  </span>
                </div>

                {/* Natural Catenary Rope SVG */}
                <div className="relative pt-2">
                  <svg
                    viewBox="0 0 600 44"
                    preserveAspectRatio="none"
                    className="pointer-events-none absolute inset-x-0 top-0 h-11 w-full"
                    aria-hidden="true"
                  >
                    <path
                      d="M 0 10 Q 300 38 600 10"
                      fill="none"
                      stroke="rgba(30,20,10,0.32)"
                      strokeWidth="4.2"
                      strokeLinecap="round"
                    />
                    <path
                      d="M 0 10 Q 300 38 600 10"
                      fill="none"
                      stroke="#d9ad7c"
                      strokeWidth="2.8"
                      strokeLinecap="round"
                    />
                  </svg>

                  <div className="relative z-10 grid grid-cols-1 gap-3 pt-3 sm:grid-cols-3">
                    {filteredClips.map((card) => (
                      <div
                        key={card.id}
                        className="group flex flex-col items-center transition-transform duration-200 hover:-translate-y-1"
                        style={{
                          marginTop: card.dropY,
                          transform: `rotate(${card.tilt}deg)`,
                        }}
                      >
                        {/* Wooden / Gold Clothespin */}
                        <div
                          className="z-10 h-4 w-2.5 rounded-sm shadow"
                          style={{
                            marginBottom: -4,
                            background: card.favorite
                              ? 'linear-gradient(90deg, #d97706, #fbbf24, #b45309)'
                              : 'linear-gradient(90deg, #b88454, #ecc698, #9c6a3d)',
                          }}
                        />
                        <div
                          className="w-full overflow-hidden rounded-[12px] border shadow-md"
                          style={{
                            background: 'var(--bg-card-solid)',
                            borderColor: 'var(--hairline)',
                          }}
                        >
                          <div
                            className="flex items-center justify-between px-2.5 py-1.5 text-white"
                            style={{ background: card.banner }}
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1 text-[11.5px] font-semibold">
                                <span className="truncate">
                                  {lang === 'zh' ? card.titleZh : card.titleEn}
                                </span>
                                {card.favorite && (
                                  <Star size={10} weight="fill" className="shrink-0 text-amber-200" />
                                )}
                              </div>
                              <div className="truncate text-[9.5px] text-white/80">
                                {lang === 'zh' ? card.subZh : card.subEn}
                              </div>
                            </div>
                          </div>
                          <div className="flex h-16 items-center justify-center px-2.5 py-2 text-center">
                            {card.kind === 'image' ? (
                              <div className="flex flex-col items-center gap-1">
                                <div className="flex h-8 w-14 items-center justify-center rounded-md border border-dashed border-blue-400/50 bg-blue-500/10 text-blue-400">
                                  <Camera size={16} weight="duotone" />
                                </div>
                                <span className="font-mono text-[9.5px]" style={{ color: 'var(--text-3)' }}>
                                  {card.meta}
                                </span>
                              </div>
                            ) : card.kind === 'color' ? (
                              <div className="flex w-full flex-col items-center gap-1">
                                <div className="h-7 w-full rounded-md" style={{ background: card.meta }} />
                                <span className="font-mono text-[10px] font-semibold" style={{ color: 'var(--text-1)' }}>
                                  {card.meta}
                                </span>
                              </div>
                            ) : (
                              <code className="line-clamp-2 font-mono text-[10.5px]" style={{ color: 'var(--text-2)' }}>
                                {card.meta}
                              </code>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                    {filteredClips.length === 0 && (
                      <div className="col-span-3 py-8 text-center text-[12px]" style={{ color: 'var(--text-3)' }}>
                        {lang === 'zh' ? '未匹配到演示卡片，试试清空搜索词' : 'No matching clip cards'}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </SpecularCard>
          </motion.div>

          <motion.div
            initial={reduceMotion ? false : { opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, amount: 0.2 }}
            transition={{ duration: 0.48, delay: 0.06 }}
            className="site-card flex flex-col justify-between rounded-[22px] p-6 lg:col-span-5"
          >
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Crop size={20} weight="duotone" style={{ color: 'var(--accent)' }} />
                  <h3 className="text-[18px] font-semibold" style={{ color: 'var(--text-1)' }}>
                    {copy.bento.screenshotTitle}
                  </h3>
                </div>
                <div className="flex items-center gap-1">
                  <kbd className="site-kbd">⌥</kbd>
                  <kbd className="site-kbd">⇧</kbd>
                  <kbd className="site-kbd">A</kbd>
                </div>
              </div>
              <p className="mt-2 text-[14px] leading-[1.6]" style={{ color: 'var(--text-2)' }}>
                {copy.bento.screenshotDesc}
              </p>
            </div>

            {/* Interactive 4-Stage Screenshot + Offline OCR Translation Workflow Preview */}
            <div className="mt-4 space-y-3">
              <div className="grid grid-cols-4 gap-1 rounded-[12px] p-1" style={{ background: 'var(--bg-subtle)' }}>
                {(
                  [
                    { id: 'window', zh: '窗口预选', en: 'Snap' },
                    { id: 'annotate', zh: '5 项标注', en: 'Draw' },
                    { id: 'translate', zh: '离线翻译', en: 'OCR/Tr' },
                    { id: 'pin', zh: '屏幕贴图', en: 'Pin' },
                  ] as const
                ).map((step) => {
                  const active = shotStage === step.id;
                  return (
                    <button
                      key={step.id}
                      type="button"
                      onClick={() => {
                        setShotStage(step.id);
                        setCompareOriginal(false);
                      }}
                      className="rounded-[9px] px-1.5 py-1.5 text-[11.5px] font-semibold transition-all cursor-pointer"
                      style={{
                        background: active ? 'var(--accent)' : 'transparent',
                        color: active ? 'var(--accent-ink)' : 'var(--text-2)',
                      }}
                    >
                      {lang === 'zh' ? step.zh : step.en}
                    </button>
                  );
                })}
              </div>

              <div
                className="relative flex min-h-[152px] flex-col justify-between overflow-hidden rounded-[14px] border p-3.5"
                style={{
                  background: theme === 'dark' ? 'rgba(13, 21, 29, 0.90)' : 'rgba(241, 246, 248, 0.94)',
                  borderColor: 'var(--accent)',
                  boxShadow: '0 0 0 1px color-mix(in srgb, var(--accent) 30%, transparent)',
                }}
              >
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span
                    className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 font-mono text-[10.5px] font-semibold text-white"
                    style={{ background: 'rgba(15, 23, 42, 0.88)' }}
                  >
                    {resolveShotBadge(shotStage, lang)}
                  </span>
                  {shotStage === 'translate' ? (
                    <button
                      type="button"
                      onPointerDown={() => setCompareOriginal(true)}
                      onPointerUp={() => setCompareOriginal(false)}
                      onPointerLeave={() => setCompareOriginal(false)}
                      onClick={() => setCompareOriginal((v) => !v)}
                      className="rounded-full border px-2.5 py-0.5 text-[10.5px] font-semibold transition-colors"
                      style={{
                        borderColor: 'var(--accent)',
                        background: compareOriginal ? 'var(--accent)' : 'var(--accent-soft)',
                        color: compareOriginal ? 'var(--accent-ink)' : 'var(--accent)',
                      }}
                    >
                      {compareBtnLabel}
                    </button>
                  ) : (
                    <PushPin
                      size={15}
                      weight={shotStage === 'pin' ? 'fill' : 'duotone'}
                      style={{ color: 'var(--accent)' }}
                    />
                  )}
                </div>

                {shotStage === 'translate' ? (
                  <p className="my-2 text-[12.5px] leading-[1.6]" style={{ color: 'var(--text-1)' }}>
                    {translatePreviewText}
                  </p>
                ) : (
                  <p className="my-2 text-[12.5px] leading-[1.6]" style={{ color: 'var(--text-1)' }}>
                    {resolveShotStageCopy(shotStage, lang)}
                  </p>
                )}

                <div className="flex items-center gap-2 font-mono text-[10.5px]" style={{ color: 'var(--text-3)' }}>
                  <span>~53ms RGBA</span>
                  <span>·</span>
                  <span>{lang === 'zh' ? '9 语种离线原位翻译' : '9-Lang Offline'}</span>
                  <span>·</span>
                  <span>{lang === 'zh' ? '最多 10 张贴图' : 'Up to 10 Pins'}</span>
                </div>
              </div>
            </div>
          </motion.div>

          {/* Cell 3 (4 cols): Smart Paste Screenshot & Local Path */}
          <motion.div
            initial={reduceMotion ? false : { opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, amount: 0.25 }}
            transition={{ duration: 0.48 }}
            className="site-card flex flex-col justify-between rounded-[22px] p-6 lg:col-span-4"
          >
            <div>
              <Image size={22} weight="duotone" style={{ color: 'var(--accent)' }} />
              <h3 className="mt-3 text-[17px] font-semibold" style={{ color: 'var(--text-1)' }}>
                {copy.bento.pasteTitle}
              </h3>
              <p className="mt-2 text-[13.5px] leading-[1.65]" style={{ color: 'var(--text-2)' }}>
                {copy.bento.pasteDesc}
              </p>
            </div>

            <div className="mt-5 space-y-2.5">
              <button
                type="button"
                onClick={() => setPasted((p) => !p)}
                className="site-btn-secondary h-9 w-full text-[12.5px]"
              >
                <kbd className="site-kbd">⌘V</kbd>
                <span>{copy.bento.pasteTrigger}</span>
              </button>
              {pasted && (
                <motion.div
                  initial={reduceMotion ? false : { opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="flex items-center gap-2 rounded-[10px] px-3 py-2 font-mono text-[11.5px]"
                  style={{ background: 'var(--status-green-soft)', color: 'var(--status-green)' }}
                >
                  <CheckCircle size={14} weight="fill" />
                  <span className="truncate">{copy.bento.pasteArchived}</span>
                </motion.div>
              )}
            </div>
          </motion.div>

          {/* Cell 4 (4 cols): 7-Day Rolling Snapshots */}
          <motion.div
            initial={reduceMotion ? false : { opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, amount: 0.25 }}
            transition={{ duration: 0.48, delay: 0.05 }}
            className="site-card flex flex-col justify-between rounded-[22px] p-6 lg:col-span-4"
          >
            <div>
              <ClockCounterClockwise size={22} weight="duotone" style={{ color: 'var(--status-green)' }} />
              <h3 className="mt-3 text-[17px] font-semibold" style={{ color: 'var(--text-1)' }}>
                {copy.bento.snapshotTitle}
              </h3>
              <p className="mt-2 text-[13.5px] leading-[1.65]" style={{ color: 'var(--text-2)' }}>
                {copy.bento.snapshotDesc}
              </p>
            </div>

            <div className="mt-5 space-y-3">
              <div className="grid grid-cols-7 gap-1.5">
                {[1, 2, 3, 4, 5, 6, 7].map((day) => (
                  <div
                    key={day}
                    className="h-6 rounded-[6px] transition-colors"
                    style={{
                      background: snapshotVerified
                        ? 'var(--status-green)'
                        : 'color-mix(in srgb, var(--accent) 26%, var(--bg-subtle))',
                      opacity: 0.45 + day * 0.08,
                    }}
                  />
                ))}
              </div>
              <button
                type="button"
                onClick={() => setSnapshotVerified((v) => !v)}
                className="site-btn-secondary h-9 w-full text-[12.5px]"
              >
                <span>
                  {snapshotVerified ? copy.bento.snapshotRestored : copy.bento.snapshotRestore}
                </span>
              </button>
            </div>
          </motion.div>

          {/* Cell 5 (4 cols): Four Global Hotkeys & Tray */}
          <motion.div
            initial={reduceMotion ? false : { opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, amount: 0.25 }}
            transition={{ duration: 0.48, delay: 0.1 }}
            className="site-card flex flex-col justify-between rounded-[22px] p-6 lg:col-span-4"
          >
            <div>
              <Keyboard size={22} weight="duotone" style={{ color: 'var(--status-orange)' }} />
              <h3 className="mt-3 text-[17px] font-semibold" style={{ color: 'var(--text-1)' }}>
                {copy.bento.panelTitle}
              </h3>
              <p className="mt-2 text-[13.5px] leading-[1.65]" style={{ color: 'var(--text-2)' }}>
                {copy.bento.panelDesc}
              </p>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-1.5">
              {(
                [
                  { zh: '快捷灵感小窗', en: 'Quick Capture', keys: ['⌥', 'Space'] },
                  { zh: '新建置顶便签', en: 'New Sticky', keys: ['⌥', '⇧', 'N'] },
                  { zh: '悬链剪贴板', en: 'Clipboard', keys: ['⌥', 'V'] },
                  { zh: '智能区域截图', en: 'Screenshot', keys: ['⌥', '⇧', 'A'] },
                ] as const
              ).map((item) => (
                <div
                  key={item.en}
                  className="flex items-center justify-between rounded-[10px] px-3 py-1.5 text-[12px]"
                  style={{ background: 'var(--bg-subtle)' }}
                >
                  <span style={{ color: 'var(--text-2)' }}>
                    {lang === 'zh' ? item.zh : item.en}
                  </span>
                  <span className="flex items-center gap-1">
                    {item.keys.map((k) => (
                      <kbd key={k} className="site-kbd">
                        {k}
                      </kbd>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          </motion.div>

          {/* Cell 6 (12 cols): Architectural Studio Glass Sovereignty Banner */}
          <motion.div
            initial={reduceMotion ? false : { opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, amount: 0.25 }}
            transition={{ duration: 0.48 }}
            className="relative overflow-hidden rounded-[22px] border p-7 sm:p-9 lg:col-span-12"
            style={{ borderColor: 'var(--bg-shell-border)' }}
          >
            <img
              src={bannerArt}
              alt=""
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full object-cover"
              style={{ opacity: theme === 'dark' ? 0.32 : 0.45 }}
            />
            <div
              className="pointer-events-none absolute inset-0"
              style={{
                background:
                  theme === 'dark'
                    ? 'linear-gradient(90deg, rgba(8,10,16,0.92) 0%, rgba(8,10,16,0.72) 55%, rgba(8,10,16,0.52) 100%)'
                    : 'linear-gradient(90deg, rgba(244,247,253,0.94) 0%, rgba(244,247,253,0.78) 55%, rgba(244,247,253,0.56) 100%)',
              }}
            />
            <div className="relative z-10 flex flex-col items-start justify-between gap-6 md:flex-row md:items-center">
              <div className="max-w-[600px]">
                <div className="flex items-center gap-2.5">
                  <ShieldCheck size={22} weight="duotone" style={{ color: 'var(--accent)' }} />
                  <h3 className="text-[20px] font-bold tracking-tight sm:text-[24px]" style={{ color: 'var(--text-1)' }}>
                    {copy.bento.sovereigntyTitle}
                  </h3>
                </div>
                <p className="mt-2.5 text-[14.5px] leading-[1.68]" style={{ color: 'var(--text-2)' }}>
                  {copy.bento.sovereigntyDesc}
                </p>
              </div>
              <a href="#download" className="site-btn-primary h-11 shrink-0 px-6 text-[14px]">
                <span>{primaryCtaLabel}</span>
              </a>
            </div>
          </motion.div>
        </div>
      </div>
    </section>
  );
}
