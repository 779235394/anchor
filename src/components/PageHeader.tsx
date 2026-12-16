import type { ReactNode } from 'react';

export interface PageHeaderMetric {
  /** 指标数值或文本（默认以 DIN 数字展示） */
  value: string | number;
  /** 指标后缀说明 */
  label?: string;
  /** 是否以航标红高亮（如逾期数量） */
  danger?: boolean;
}

interface PageHeaderProps {
  /** 视图标题 */
  title: string;
  /** 可选标题胶囊内嵌 DIN 统计指标 */
  metrics?: PageHeaderMetric[];
  /** 可选标题胶囊副文案（简短文本） */
  subtitle?: string;
  /** 中间工具区（如分段控件、筛选器等） */
  center?: ReactNode;
  /** 右侧操作区（胶囊按钮组） */
  actions?: ReactNode;
  /** 第二行可选扩展工具条（筛选条、行内创建表单等） */
  subbar?: ReactNode;
  /** 是否悬浮覆盖在滚动内容上方（true 时内容从胶囊下方滚过） */
  floating?: boolean;
}

/**
 * 统一悬浮玻璃胶囊页头：
 * 外层整条作为全宽透明窗口拖拽带（挂载 `data-tauri-drag-region="deep"`），
 * 内部交互胶囊自动跳过拖拽，确保胶囊间空白区均可平滑拖动与双击缩放窗口。
 */
export function PageHeader({
  title,
  metrics,
  subtitle,
  center,
  actions,
  subbar,
  floating = false,
}: PageHeaderProps) {
  const outerClass = floating
    ? 'absolute top-0 inset-x-0 z-20 shrink-0 px-4 xl:px-6 pt-3.5 pb-2 select-none pointer-events-none'
    : 'relative z-20 shrink-0 px-4 xl:px-6 pt-3.5 pb-2.5 select-none';

  return (
    <header data-tauri-drag-region="deep" className={outerClass}>
      <div
        data-tauri-drag-region="deep"
        className="h-[42px] flex flex-nowrap items-center gap-2 pointer-events-auto min-w-0"
      >
        {/* 标题与 DIN 读数悬浮玻璃胶囊 */}
        <div
          data-tauri-drag-region="deep"
          className="ap-lg h-[40px] px-3.5 xl:px-4 rounded-full inline-flex items-center gap-2.5 xl:gap-3 shrink-0 whitespace-nowrap"
        >
          <h1
            className="text-[15.5px] xl:text-[16.5px] font-semibold tracking-[-0.015em] leading-none"
            style={{ color: 'var(--text-1)' }}
          >
            {title}
          </h1>
          {metrics && metrics.length > 0 && (
            <div className="inline-flex items-center gap-2 xl:gap-2.5">
              {metrics.map((m, i) => (
                <span
                  key={i}
                  className="inline-flex items-baseline gap-1 text-[12px]"
                  style={{ color: m.danger ? 'var(--status-red)' : 'var(--text-2)' }}
                >
                  <span className="ap-din text-[13.5px] font-bold">{m.value}</span>
                  {m.label && <span>{m.label}</span>}
                </span>
              ))}
            </div>
          )}
          {subtitle && (
            <span className="text-[12px] truncate max-w-[240px] xl:max-w-[320px]" style={{ color: 'var(--text-2)' }}>
              {subtitle}
            </span>
          )}
        </div>

        {/* 中间控件槽（分段控件 / 周期切换 / 筛选器，单行防折行） */}
        {center && <div className="flex flex-nowrap items-center gap-1.5 xl:gap-2 min-w-0 shrink-0">{center}</div>}

        {/* 弹性拖拽留白区 */}
        <div data-tauri-drag-region="deep" className="flex-1 min-w-[6px] h-[36px]" />

        {/* 右侧操作按钮胶囊槽（单行防折行） */}
        {actions && <div className="flex flex-nowrap items-center gap-1.5 xl:gap-2 shrink-0 whitespace-nowrap">{actions}</div>}
      </div>

      {subbar && <div className="mt-2.5 pointer-events-auto">{subbar}</div>}
    </header>
  );
}
