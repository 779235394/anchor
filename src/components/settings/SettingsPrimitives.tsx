import type { ReactNode } from 'react';

/**
 * 判断一组设置文本是否命中用户输入的搜索关键词（支持空格分词与大小写不敏感匹配）
 */
export function matchesSettingsQuery(
  query: string,
  ...parts: Array<string | undefined | null | false>
): boolean {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return true;
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const haystack = parts
    .filter((item): item is string => typeof item === 'string' && item.length > 0)
    .join(' ')
    .toLowerCase();
  return tokens.every((tk) => haystack.includes(tk));
}

export interface SettingsSwitchProps {
  checked: boolean;
  disabled?: boolean;
  ariaLabel?: string;
  onToggle: () => void;
}

/**
 * 设置中心全局唯一标准开关控件（40x22）：
 * 开启态统一跟随当前主题强调色 `--accent`，关闭态采用 `--bg-muted` 配细描边，确保十一套诗境下轮廓清晰。
 */
export function SettingsSwitch({
  checked,
  disabled,
  ariaLabel,
  onToggle,
}: SettingsSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={onToggle}
      className="relative inline-flex h-[22px] w-[40px] shrink-0 items-center rounded-full p-0 ap-ease disabled:opacity-45 disabled:cursor-not-allowed"
      style={{
        background: checked ? 'var(--accent)' : 'var(--bg-muted)',
        border: checked ? '0.5px solid transparent' : '0.5px solid var(--hairline)',
      }}
    >
      <span
        className="pointer-events-none block h-[18px] w-[18px] rounded-full bg-white shadow-sm transition-transform duration-200"
        style={{
          transform: checked ? 'translateX(18.5px)' : 'translateX(1.5px)',
        }}
      />
    </button>
  );
}

export interface SettingsGroupProps {
  id?: string;
  /** 分组上方简短标题 */
  title: string;
  /** 右上角可选辅助状态或简短提示 */
  hint?: ReactNode;
  /** 搜索过滤态下展示的所属板块微胶囊 */
  categoryBadge?: string;
  /** 点击所属板块微胶囊时切回对应分类 */
  onCategoryClick?: () => void;
  /** 是否为高危操作区（启用航标红标题与警示细描边） */
  danger?: boolean;
  children: ReactNode;
}

/**
 * 标准设置分组实色面板：
 * 承载于 `--bg-card` 实色表面（14px 圆角、1px 细描边、静止零阴影），内部行采用左内缩 16px 分割线，杜绝卡片套卡片。
 */
export function SettingsGroup({
  id,
  title,
  hint,
  categoryBadge,
  onCategoryClick,
  danger = false,
  children,
}: SettingsGroupProps) {
  const borderColor = danger
    ? 'color-mix(in srgb, var(--status-red) 34%, var(--hairline))'
    : 'var(--hairline)';

  return (
    <section id={id} className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-1">
        <div className="flex items-center gap-2 min-w-0">
          <h2
            className="text-[13px] font-semibold tracking-[-0.005em]"
            style={{ color: danger ? 'var(--status-red)' : 'var(--text-2)' }}
          >
            {title}
          </h2>
          {categoryBadge && (
            <button
              type="button"
              onClick={onCategoryClick}
              className="px-2 py-0.5 rounded-full text-[11px] font-medium ap-ease hover:opacity-85"
              style={{
                background: 'var(--accent-soft)',
                color: 'var(--accent)',
              }}
            >
              {categoryBadge}
            </button>
          )}
        </div>
        {hint && (
          <div className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
            {hint}
          </div>
        )}
      </div>

      <div
        className="ap-settings-surface rounded-[14px] overflow-hidden"
        style={{
          background: 'var(--bg-card)',
          border: `1px solid ${borderColor}`,
        }}
      >
        {children}
      </div>
    </section>
  );
}

export interface SettingsRowProps {
  /** 行首可选功能图标徽章（如四合一热键矩阵） */
  icon?: ReactNode;
  /** 左侧主标题 */
  label: ReactNode;
  /** 左侧可选单行或简短辅助说明 */
  description?: ReactNode;
  /** 右侧交互控件槽 */
  children?: ReactNode;
  /** 是否使用航标红高亮主标题 */
  danger?: boolean;
  /** 是否采用紧凑行高（用于快照列表或单行状态条） */
  compact?: boolean;
}

/**
 * 标准左右对齐设置行：
 * 左侧标题与精炼说明限制合理阅读跨度，右侧控件垂直居中对齐。
 */
export function SettingsRow({
  icon,
  label,
  description,
  children,
  danger = false,
  compact = false,
}: SettingsRowProps) {
  return (
    <div
      className={`ap-settings-item relative flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 sm:gap-5 px-4 ${
        compact ? 'py-2.5 min-h-[44px]' : 'py-3 min-h-[50px]'
      }`}
    >
      <div className="flex items-center gap-3 min-w-0 flex-1 max-w-[560px]">
        {icon && (
          <span
            className="w-7 h-7 rounded-[8px] shrink-0 inline-flex items-center justify-center"
            style={{
              background: 'var(--bg-subtle)',
              border: '0.5px solid var(--hairline-soft)',
              color: 'var(--accent)',
            }}
          >
            {icon}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div
            className="text-[13.5px] font-medium leading-snug flex flex-wrap items-center gap-2"
            style={{ color: danger ? 'var(--status-red)' : 'var(--text-1)' }}
          >
            {label}
          </div>
          {description && (
            <div
              className="text-[12px] leading-relaxed mt-0.5"
              style={{ color: 'var(--text-3)' }}
            >
              {description}
            </div>
          )}
        </div>
      </div>

      {children && (
        <div className="flex flex-wrap items-center gap-2 shrink-0">{children}</div>
      )}
    </div>
  );
}

export interface SettingsBlockProps {
  className?: string;
  style?: React.CSSProperties;
  children: ReactNode;
}

/**
 * 分组面板内部的全宽自定义内容块（与相邻行自动共享左内缩 16px 的柔和分割线）
 */
export function SettingsBlock({ className = '', style, children }: SettingsBlockProps) {
  return (
    <div className={`ap-settings-item relative px-4 py-3.5 ${className}`} style={style}>
      {children}
    </div>
  );
}
