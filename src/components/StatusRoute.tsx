import { TASK_STATUS_ORDER, type Lang, type TaskStatus } from '@/domain/types';
import { taskStatusLabel } from '@/i18n';

interface StatusRouteProps {
  /** 当前任务流转状态 */
  status: TaskStatus;
  /** 界面语言 */
  lang: Lang;
  /** 点击任意节点推进状态回调 */
  onChange: (nextStatus: TaskStatus) => void;
}

const NODE_POSITIONS = [0, 33.333, 66.666, 100];

/**
 * 航海「航线状态条」：
 * 4 个状态节点（待办 → 进行中 → 待确认 → 完成）连成一条航线，
 * 锚标沿航线弹簧滑动至当前节点，点击任意节点即可直接推进或回退状态。
 */
export function StatusRoute({ status, lang, onChange }: StatusRouteProps) {
  const curIdx = Math.max(0, TASK_STATUS_ORDER.indexOf(status));
  const curPos = NODE_POSITIONS[curIdx];

  return (
    <div
      role="group"
      aria-label={lang === 'zh' ? '任务状态' : 'Task status'}
      className="relative h-[62px] select-none"
    >
      {/* 航线底轨与已航行进度线 */}
      <div
        className="absolute left-[14px] right-[14px] top-[30px] h-[2px] rounded-full"
        style={{ background: 'var(--line)' }}
      >
        <i
          className="absolute left-0 top-0 bottom-0 rounded-full block"
          style={{
            width: `${curPos}%`,
            background: 'var(--accent)',
            transition: 'width 520ms var(--spring)',
          }}
        />
      </div>

      {/* 顶部滑行锚标 */}
      <div
        aria-hidden="true"
        className="absolute left-[14px] right-[14px] top-0 h-[18px] pointer-events-none"
      >
        <svg
          viewBox="0 0 24 24"
          className="absolute top-0 w-[18px] h-[18px] -ml-[9px]"
          style={{
            left: `${curPos}%`,
            color: 'var(--accent)',
            transition: 'left 520ms var(--spring)',
          }}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="12" cy="5.5" r="2.2" />
          <line x1="12" y1="7.7" x2="12" y2="19.5" />
          <line x1="8.5" y1="11" x2="15.5" y2="11" />
          <path d="M5.5 14.5C5.5 18 8.4 20 12 20C15.6 20 18.5 18 18.5 14.5" />
        </svg>
      </div>

      {/* 四个交互节点与标签 */}
      <div className="absolute left-[14px] right-[14px] top-0 bottom-0">
        {TASK_STATUS_ORDER.map((st, idx) => {
          const pos = NODE_POSITIONS[idx];
          const isPast = idx < curIdx;
          const isCur = idx === curIdx;
          const label = taskStatusLabel(st, lang);

          let nodeBg = 'var(--surface)';
          let nodeBorder = 'var(--line)';
          let nodeShadow = 'none';
          if (isPast) {
            nodeBg = 'var(--accent)';
            nodeBorder = 'var(--accent)';
          } else if (isCur) {
            nodeBg = 'var(--surface)';
            nodeBorder = 'var(--accent)';
            nodeShadow = '0 0 0 4px color-mix(in srgb, var(--accent) 22%, transparent)';
          }

          return (
            <button
              key={st}
              type="button"
              onClick={() => onChange(st)}
              title={label}
              className="group absolute top-[14px] -ml-[32px] w-[64px] h-[48px] bg-transparent border-0"
              style={{ left: `${pos}%` }}
            >
              <span
                className="block absolute left-1/2 top-[10px] -ml-[7px] w-[14px] h-[14px] rounded-full transition-[border-color,background-color,box-shadow] duration-200"
                style={{
                  background: nodeBg,
                  border: `2px solid ${nodeBorder}`,
                  boxShadow: nodeShadow,
                }}
              />
              <span
                className="block absolute left-1/2 top-[29px] -translate-x-1/2 text-[12px] whitespace-nowrap transition-colors duration-150 group-hover:text-[var(--text-1)]"
                style={{
                  color: isCur ? 'var(--text-1)' : 'var(--text-3)',
                  fontWeight: isCur ? 600 : 400,
                }}
              >
                {label}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
