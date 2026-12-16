import { useMemo } from 'react';
import { parseLocalDate, weekdayLabel } from '@/domain/date';
import type { Lang } from '@/domain/types';

interface TodayGaugeProps {
  /** 当日 YYYY-MM-DD 日期串 */
  today: string;
  /** 今日已完成任务数 */
  done: number;
  /** 今日总任务数（未完成池 + 今日已完成） */
  total: number;
  /** 当前界面语言 */
  lang: Lang;
  /** 是否处于知识库 48px 图标栏收起态 */
  compact?: boolean;
}

const MONTH_ZH = ['一月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '十二月'];
const MONTH_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 24 刻度罗盘环几何坐标预计算（避免每次渲染重复三角运算） */
const COMPASS_TICKS = Array.from({ length: 24 }, (_, idx) => {
  const angle = (idx / 24) * Math.PI * 2 - Math.PI / 2;
  const isMajor = idx % 6 === 0;
  const r1 = 22;
  const r2 = isMajor ? 27 : 25.5;
  return {
    idx,
    isMajor,
    x1: Number((30 + r1 * Math.cos(angle)).toFixed(2)),
    y1: Number((30 + r1 * Math.sin(angle)).toFixed(2)),
    x2: Number((30 + r2 * Math.cos(angle)).toFixed(2)),
    y2: Number((30 + r2 * Math.sin(angle)).toFixed(2)),
  };
});

/**
 * 侧栏顶部「今日锚点」24 刻度罗盘表盘：
 * 刻度按今日完成进度点亮强调色，展开态同时展示 DIN 大日期与完成计数。
 */
export function TodayGauge({ today, done, total, lang, compact = false }: TodayGaugeProps) {
  const litCount = useMemo(() => {
    if (total <= 0) return 0;
    return Math.min(24, Math.max(0, Math.round((done / total) * 24)));
  }, [done, total]);

  const dateObj = useMemo(() => parseLocalDate(today), [today]);
  const dayNum = dateObj.getDate();
  const monthText = lang === 'zh' ? MONTH_ZH[dateObj.getMonth()] : MONTH_EN[dateObj.getMonth()];
  const weekText = weekdayLabel(today, lang);

  return (
    <div
      className={`flex items-center transition-[gap,padding] duration-300 ${
        compact ? 'justify-center px-0 pb-3 pt-1 gap-0' : 'gap-3 px-1.5 pb-3.5 pt-1'
      }`}
    >
      <svg
        viewBox="0 0 60 60"
        className="shrink-0 transition-[width,height] duration-300"
        style={{ width: compact ? 38 : 54, height: compact ? 38 : 54 }}
        aria-label={lang === 'zh' ? `今日完成 ${done}/${total}` : `Today ${done}/${total}`}
      >
        {COMPASS_TICKS.map((tick) => (
          <line
            key={tick.idx}
            x1={tick.x1}
            y1={tick.y1}
            x2={tick.x2}
            y2={tick.y2}
            stroke={tick.idx < litCount ? 'var(--accent)' : 'var(--line)'}
            strokeWidth={tick.isMajor ? 2 : 1.4}
            strokeLinecap="round"
            style={{ transition: 'stroke 360ms var(--ease)' }}
          />
        ))}
        <text
          x="30"
          y="33.5"
          textAnchor="middle"
          className="ap-din"
          fontSize="11"
          fontWeight="700"
          fill="var(--text-1)"
        >
          {done}
          <tspan fill="var(--text-3)" fontSize="8">
            /{total}
          </tspan>
        </text>
      </svg>

      {!compact && (
        <div className="min-w-0 whitespace-nowrap overflow-hidden">
          <div
            className="ap-din text-[38px] leading-[0.9] font-bold"
            style={{ color: 'var(--text-1)' }}
          >
            {dayNum}
          </div>
          <div className="text-[11.5px] mt-1 leading-[1.35]" style={{ color: 'var(--text-2)' }}>
            <div>
              {weekText} · {monthText}
            </div>
            <div>
              {lang === 'zh' ? '今日完成 ' : 'Done '}
              <span className="ap-din font-bold" style={{ color: 'var(--text-1)' }}>
                {done}
              </span>
              <span style={{ color: 'var(--text-3)' }}> / </span>
              <span className="ap-din">{total}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
