import { useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import {
  Camera,
  CheckCircle,
  ClipboardText,
  ClockCounterClockwise,
  Command,
  Crop,
  Image,
  Keyboard,
  MagnifyingGlass,
  Palette,
  PencilSimple,
  PushPin,
  ShieldCheck,
  Star,
} from '@phosphor-icons/react';
import type { AccentKey, Lang, SiteCopy, ThemeMode } from '@/i18n/copy';
import { SpecularCard } from './SpecularCard';

interface FeatureBentoProps {
  copy: SiteCopy;
  lang: Lang;
  theme: ThemeMode;
  accent: AccentKey;
  onSelectAccent: (accent: AccentKey) => void;
  primaryCtaLabel: string;
}

const ACCENT_SWATCHES: Array<{ key: AccentKey; color: string }> = [
  { key: 'blue', color: '#0A84FF' },
  { key: 'indigo', color: '#5E5CE6' },
  { key: 'teal', color: '#14B8A6' },
  { key: 'graphite', color: '#78787D' },
];

const SEARCH_CORPUS = [
  { id: 's1', kindZh: '日程排期', kindEn: 'Schedule', zh: '十二月迭代排期与农历甘特', en: 'December sprint calendar & lunar view' },
  { id: 's2', kindZh: '知识库', kindEn: 'Docs', zh: 'v1.4 专业级 Markdown 编辑器与双链架构.md', en: 'v1.4 Pro Markdown editor & wikilink spec.md' },
  { id: 's3', kindZh: 'PDF', kindEn: 'PDF', zh: '产品架构评审与接口规范手册.pdf', en: 'Architecture review & API specification.pdf' },
  { id: 's4', kindZh: '待办', kindEn: 'Task', zh: '校准 Git 同步记录级 LWW 合并用例', en: 'Verify Git record-level LWW merge suite' },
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
    titleZh: '品牌主色',
    titleEn: 'Brand Accent',
    subZh: '色值 · 2 分钟前 · Figma',
    subEn: 'Color · 2m ago · Figma',
    meta: '#0A84FF',
    banner: '#7C3AED',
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
  onSelectAccent,
  primaryCtaLabel,
}: FeatureBentoProps) {
  const reduceMotion = useReducedMotion();
  const [query, setQuery] = useState('');
  const [clipQuery, setClipQuery] = useState('');
  const [shotStage, setShotStage] = useState<'window' | 'annotate' | 'pin'>('window');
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
      ? `${import.meta.env.BASE_URL}images/obsidian-glass-art.jpg`
      : `${import.meta.env.BASE_URL}images/porcelain-glass-art.jpg`;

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

        {/* Exact 6-Cell Asymmetric Grid: 7+5, 4+4+4, 12 */}
        <div className="mt-10 grid grid-cols-1 gap-5 lg:grid-cols-12">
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

          {/* Cell 2 (5 cols): Live 4-Accent Atmosphere Switcher */}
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

            <div className="mt-6 grid grid-cols-2 gap-2.5">
              {ACCENT_SWATCHES.map((sw) => {
                const active = accent === sw.key;
                return (
                  <button
                    key={sw.key}
                    type="button"
                    onClick={() => onSelectAccent(sw.key)}
                    className="flex items-center gap-2.5 rounded-[12px] border px-3.5 py-3 text-left transition-all"
                    style={{
                      background: active ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                      borderColor: active ? 'var(--accent)' : 'var(--hairline-soft)',
                    }}
                  >
                    <span
                      className="h-4 w-4 shrink-0 rounded-full"
                      style={{
                        background: sw.color,
                        boxShadow: active ? `0 0 0 3px color-mix(in srgb, ${sw.color} 32%, transparent)` : 'none',
                      }}
                    />
                    <span className="text-[13px] font-semibold" style={{ color: 'var(--text-1)' }}>
                      {copy.bento.accentNames[sw.key]}
                    </span>
                  </button>
                );
              })}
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
                    <span
                      className="rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                      style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                    >
                      v1.1.0
                    </span>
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

            {/* Interactive 3-Stage Screenshot Workflow Preview */}
            <div className="mt-4 space-y-3">
              <div className="grid grid-cols-3 gap-1.5 rounded-[12px] p-1" style={{ background: 'var(--bg-subtle)' }}>
                {(
                  [
                    { id: 'window', zh: '窗口预选', en: 'Auto Snap' },
                    { id: 'annotate', zh: '5 项标注', en: 'Annotate' },
                    { id: 'pin', zh: '屏幕贴图', en: 'Screen Pin' },
                  ] as const
                ).map((step) => {
                  const active = shotStage === step.id;
                  return (
                    <button
                      key={step.id}
                      type="button"
                      onClick={() => setShotStage(step.id)}
                      className="rounded-[9px] px-2 py-1.5 text-[12px] font-semibold transition-all cursor-pointer"
                      style={{
                        background: active ? 'var(--accent)' : 'transparent',
                        color: active ? '#ffffff' : 'var(--text-2)',
                      }}
                    >
                      {lang === 'zh' ? step.zh : step.en}
                    </button>
                  );
                })}
              </div>

              <div
                className="relative flex h-[142px] flex-col justify-between overflow-hidden rounded-[14px] border p-3.5"
                style={{
                  background: theme === 'dark' ? 'rgba(9, 13, 22, 0.85)' : 'rgba(241, 245, 249, 0.9)',
                  borderColor: 'var(--accent)',
                  boxShadow: '0 0 0 1px color-mix(in srgb, var(--accent) 30%, transparent)',
                }}
              >
                <div className="flex items-center justify-between text-[11px]">
                  <span
                    className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 font-mono text-[10.5px] font-semibold text-white"
                    style={{ background: 'rgba(15, 23, 42, 0.88)' }}
                  >
                    {shotStage === 'window' && (lang === 'zh' ? 'Anchor · 1440 × 900' : 'Anchor · 1440 × 900')}
                    {shotStage === 'annotate' && (lang === 'zh' ? '矩形 · 箭头 · 马赛克 · 文字 · 撤销' : 'Rect · Arrow · Mosaic · Text · Undo')}
                    {shotStage === 'pin' && (lang === 'zh' ? '跨全屏等比贴图 · 125%' : 'Aspect-Locked Pin · 125%')}
                  </span>
                  <PushPin
                    size={15}
                    weight={shotStage === 'pin' ? 'fill' : 'duotone'}
                    style={{ color: 'var(--accent)' }}
                  />
                </div>

                <p className="text-[12.5px] leading-[1.6]" style={{ color: 'var(--text-1)' }}>
                  {shotStage === 'window'
                    ? lang === 'zh'
                      ? '零编码 RGBA 毫秒冻结屏幕，首帧即高亮鼠标所在 App 窗口；单击锁定、双击秒复制、拖动无缝切换自由框选。'
                      : 'Zero-encode RGBA capture highlights the App window under your cursor on frame 0. Click to lock, double-click to copy, or drag to crop.'
                    : shotStage === 'annotate'
                      ? lang === 'zh'
                        ? '支持 8× 像素放大镜按 C 取色、3 档画笔涂抹马赛克，以及支持原地二次编辑、与保存成图零跳变对齐的中文文字标注。'
                        : '8× pixel magnifier with C color pick, 3-size brush mosaic, and IME-safe re-editable text aligned to sub-pixel precision.'
                      : lang === 'zh'
                        ? '贴图悬浮于全屏应用之上且原生锁定宽高比绝不拉伸，滚轮 25%–400% 缩放与 4 档透明度，同时自动存入剪贴板随时再贴。'
                        : 'Floats above fullscreen apps with native aspect-ratio lock, 25%–400% wheel zoom, 4 opacity presets, and automatic clipboard history sync.'}
                </p>

                <div className="flex items-center gap-2 font-mono text-[10.5px]" style={{ color: 'var(--text-3)' }}>
                  <span>~53ms RGBA</span>
                  <span>·</span>
                  <span>{lang === 'zh' ? '零额外权限' : 'Zero Extra Perms'}</span>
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
