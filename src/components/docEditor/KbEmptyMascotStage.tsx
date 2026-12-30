import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Anchor, FileText } from 'lucide-react';
import type { Lang } from '@/domain/types';
import { getDict } from '@/i18n';
import mascotBodyImg from '@/assets/kb-mascot-body.webp';
import mascotHandsBImg from '@/assets/kb-mascot-hands-b.webp';
import mascotHeadBlinkImg from '@/assets/kb-mascot-head-blink.webp';
import mascotHeadHappyImg from '@/assets/kb-mascot-head-happy.webp';
import mascotHeadOpenImg from '@/assets/kb-mascot-head-open.webp';
import mascotNoteLeftImg from '@/assets/kb-mascot-note-left.webp';
import mascotNoteRightImg from '@/assets/kb-mascot-note-right.webp';
import mascotSparklesImg from '@/assets/kb-mascot-sparkles.webp';
import mascotStarTopImg from '@/assets/kb-mascot-star-top.webp';

export interface KbEmptyRecentDocItem {
  relPath: string;
  title: string;
  parentPath: string;
}

interface KbEmptyMascotStageProps {
  recentDocs: KbEmptyRecentDocItem[];
  lang: Lang;
  onSelectDoc: (relPath: string) => void;
}

interface FloatingBubble {
  id: number;
  text: string;
}

interface BurstStar {
  id: number;
  bx: string;
  by: string;
  br: string;
  isStar: boolean;
}

/** 爆发星屑固定角度分布，点击角色时沿四周轻盈散开 */
const BURST_ANGLES = [-150, -112, -72, -32, 18, 156, -92] as const;

/**
 * 知识库空白页主体：上方呈现可交互的分层动态卡通小锚手，下方仅展示「最近编辑」文档列表。
 */
export function KbEmptyMascotStage({
  recentDocs,
  lang,
  onSelectDoc,
}: KbEmptyMascotStageProps) {
  const t = getDict(lang);

  // 动态状态：打字敲键交替帧、自然眨眼、悬停/点击开心态、悬停文档联动
  const [typingAlt, setTypingAlt] = useState(false);
  const [isBlinking, setIsBlinking] = useState(false);
  const [isHoveringMascot, setIsHoveringMascot] = useState(false);
  const [isCelebrating, setIsCelebrating] = useState(false);
  const [bounceSeed, setBounceSeed] = useState(0);
  const [hoveredDocTitle, setHoveredDocTitle] = useState<string | null>(null);
  const [bubbles, setBubbles] = useState<FloatingBubble[]>([]);
  const [burstStars, setBurstStars] = useState<BurstStar[]>([]);

  // 动效与指针跟随所需的非渲染状态引用（按需唤醒 rAF，静止时零空转）
  const headFollowRef = useRef<HTMLDivElement | null>(null);
  const propsParallaxRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const targetPtrRef = useRef({ x: 0, y: 0 });
  const currentPtrRef = useRef({ x: 0, y: 0 });
  const rafIdRef = useRef<number | null>(null);
  const reducedMotionRef = useRef(false);
  const celebrateTimerRef = useRef<number | null>(null);
  const seqIdRef = useRef(0);
  const bubbleCursorRef = useRef(0);

  // 是否处于开心月牙笑状态（悬停角色、点击互动或悬停下方最近编辑文档）
  const isHappy = isCelebrating || isHoveringMascot || hoveredDocTitle !== null;

  /** 启动按需阻尼指针跟随，插值收敛后自动停帧以节省电量 */
  const ensureParallaxLoop = useCallback(() => {
    if (reducedMotionRef.current || rafIdRef.current !== null) return;

    const step = () => {
      const target = targetPtrRef.current;
      const cur = currentPtrRef.current;
      cur.x += (target.x - cur.x) * 0.12;
      cur.y += (target.y - cur.y) * 0.12;

      const headEl = headFollowRef.current;
      if (headEl) {
        const rotDeg = (cur.x * 4.8).toFixed(2);
        const tx = (cur.x * 3.0).toFixed(2);
        const ty = (cur.y * 2.6).toFixed(2);
        headEl.style.transform = `translate3d(${tx}px, ${ty}px, 0) rotate(${rotDeg}deg)`;
      }

      const propsEl = propsParallaxRef.current;
      if (propsEl) {
        const px = (-cur.x * 6.5).toFixed(2);
        const py = (-cur.y * 5.0).toFixed(2);
        propsEl.style.transform = `translate3d(${px}px, ${py}px, 0)`;
      }

      const settled =
        Math.abs(target.x - cur.x) < 0.002 && Math.abs(target.y - cur.y) < 0.002;
      if (settled) {
        cur.x = target.x;
        cur.y = target.y;
        rafIdRef.current = null;
        return;
      }
      rafIdRef.current = window.requestAnimationFrame(step);
    };

    rafIdRef.current = window.requestAnimationFrame(step);
  }, []);

  /** 监听系统“减弱动态效果”偏好，并在卸载时清理动画帧与定时器 */
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const syncReduced = () => {
      reducedMotionRef.current = mq.matches;
      if (mq.matches && rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
    syncReduced();
    mq.addEventListener('change', syncReduced);
    return () => {
      mq.removeEventListener('change', syncReduced);
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      if (celebrateTimerRef.current !== null) {
        window.clearTimeout(celebrateTimerRef.current);
      }
    };
  }, []);

  /** 真实敲键盘节律循环：连敲 4~6 下后稍作停顿思考，窗口隐藏或减弱动态时零空转 */
  useEffect(() => {
    let timerId: number | null = null;
    let remainingTaps = 5;
    let disposed = false;

    const clearTimer = () => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
    };

    const scheduleNextTap = () => {
      if (disposed || document.hidden || reducedMotionRef.current) return;
      if (remainingTaps > 0) {
        remainingTaps -= 1;
        timerId = window.setTimeout(() => {
          setTypingAlt((prev) => !prev);
          scheduleNextTap();
        }, 290 + Math.floor(Math.random() * 130));
      } else {
        // 短暂停顿片刻模拟思考，再进入下一段打字连击
        remainingTaps = 4 + Math.floor(Math.random() * 4);
        timerId = window.setTimeout(() => {
          setTypingAlt(false);
          scheduleNextTap();
        }, 950 + Math.floor(Math.random() * 650));
      }
    };

    const handleVisibility = () => {
      clearTimer();
      if (!document.hidden && !reducedMotionRef.current) {
        scheduleNextTap();
      }
    };

    scheduleNextTap();
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      disposed = true;
      clearTimer();
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  /** 定时自然眨眼循环：每隔 2.8~4.6 秒轻轻眨眼 170ms */
  useEffect(() => {
    let waitTimer: number | null = null;
    let openTimer: number | null = null;
    let disposed = false;

    const clearAll = () => {
      if (waitTimer !== null) {
        window.clearTimeout(waitTimer);
        waitTimer = null;
      }
      if (openTimer !== null) {
        window.clearTimeout(openTimer);
        openTimer = null;
      }
    };

    const scheduleBlink = () => {
      if (disposed || document.hidden || reducedMotionRef.current) return;
      waitTimer = window.setTimeout(() => {
        setIsBlinking(true);
        openTimer = window.setTimeout(() => {
          setIsBlinking(false);
          scheduleBlink();
        }, 170);
      }, 2800 + Math.floor(Math.random() * 1800));
    };

    const handleVisibility = () => {
      clearAll();
      setIsBlinking(false);
      if (!document.hidden && !reducedMotionRef.current) {
        scheduleBlink();
      }
    };

    scheduleBlink();
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      disposed = true;
      clearAll();
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  /** 点击角色触发开心反应：切换月牙大笑、弹性轻跳、绽放星屑并飘出暖心气泡 */
  const triggerCelebrate = useCallback(() => {
    setIsCelebrating(true);
    setBounceSeed((n) => n + 1);

    const bubbleTexts = t.kbMascotBubbles;
    const text = bubbleTexts[bubbleCursorRef.current % bubbleTexts.length];
    bubbleCursorRef.current += 1;
    seqIdRef.current += 1;
    const bubbleId = seqIdRef.current;

    setBubbles((prev) => [...prev.slice(-2), { id: bubbleId, text }]);
    window.setTimeout(() => {
      setBubbles((prev) => prev.filter((item) => item.id !== bubbleId));
    }, 2250);

    if (!reducedMotionRef.current) {
      const batchPrefix = bubbleId * 10;
      const stars: BurstStar[] = BURST_ANGLES.map((deg, idx) => {
        const rad = (deg * Math.PI) / 180;
        const dist = 76 + (idx % 3) * 24;
        return {
          id: batchPrefix + idx,
          bx: `${Math.round(Math.cos(rad) * dist)}px`,
          by: `${Math.round(Math.sin(rad) * dist)}px`,
          br: `${idx % 2 === 0 ? 45 : -45}deg`,
          isStar: idx % 2 === 0,
        };
      });
      setBurstStars((prev) => [...prev.slice(-14), ...stars]);
      window.setTimeout(() => {
        const idSet = new Set(stars.map((s) => s.id));
        setBurstStars((prev) => prev.filter((s) => !idSet.has(s.id)));
      }, 880);
    }

    if (celebrateTimerRef.current !== null) {
      window.clearTimeout(celebrateTimerRef.current);
    }
    celebrateTimerRef.current = window.setTimeout(() => {
      setIsCelebrating(false);
      celebrateTimerRef.current = null;
    }, 1250);
  }, [t.kbMascotBubbles]);

  const handleStageMouseMove = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      const el = stageRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const nx = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      const ny = ((event.clientY - rect.top) / rect.height) * 2 - 1;
      targetPtrRef.current = {
        x: Math.max(-1, Math.min(1, nx)),
        y: Math.max(-1, Math.min(1, ny)),
      };
      ensureParallaxLoop();
    },
    [ensureParallaxLoop],
  );

  const handleStageMouseLeave = useCallback(() => {
    setIsHoveringMascot(false);
    if (hoveredDocTitle === null) {
      targetPtrRef.current = { x: 0, y: 0 };
      ensureParallaxLoop();
    }
  }, [ensureParallaxLoop, hoveredDocTitle]);

  const handleRowMouseEnter = useCallback(
    (title: string) => {
      setHoveredDocTitle(title);
      targetPtrRef.current = { x: 0.08, y: 0.72 };
      ensureParallaxLoop();
    },
    [ensureParallaxLoop],
  );

  const handleRowMouseLeave = useCallback(() => {
    setHoveredDocTitle(null);
    if (!isHoveringMascot) {
      targetPtrRef.current = { x: 0, y: 0 };
      ensureParallaxLoop();
    }
  }, [ensureParallaxLoop, isHoveringMascot]);

  // 计算当前应展示的头部表情层
  const activeHeadState = useMemo<'happy' | 'blink' | 'open'>(() => {
    if (isHappy) return 'happy';
    if (isBlinking) return 'blink';
    return 'open';
  }, [isBlinking, isHappy]);

  const statusText = useMemo(() => {
    if (hoveredDocTitle !== null) {
      return t.kbMascotHoverDoc(hoveredDocTitle);
    }
    return t.kbMascotIdleStatus;
  }, [hoveredDocTitle, t]);

  return (
    <div
      data-tauri-drag-region="false"
      className="w-full max-w-[440px] flex flex-col items-center"
    >
      {/* 上半区：轻盈去外框，动态分层卡通小锚手直接悬浮于画布上 */}
      <div
        ref={stageRef}
        role="button"
        tabIndex={0}
        aria-label={t.kbMascotAlt}
        onClick={triggerCelebrate}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            triggerCelebrate();
          }
        }}
        onMouseEnter={() => setIsHoveringMascot(true)}
        onMouseMove={handleStageMouseMove}
        onMouseLeave={handleStageMouseLeave}
        className="ap-kb-mascot-stage relative w-full flex flex-col items-center justify-center pt-2 pb-1 outline-none"
      >
        {/* 点击飘出的暖心记录气泡 */}
        <div className="pointer-events-none absolute inset-0 overflow-visible z-30">
          {bubbles.map((item) => (
            <div key={item.id} className="ap-kb-mascot-bubble">
              {item.text}
            </div>
          ))}
        </div>

        {/* 点击绽放的星光粒子 */}
        <div className="pointer-events-none absolute inset-0 overflow-visible z-20">
          {burstStars.map((star) => {
            const style = {
              '--bx': star.bx,
              '--by': star.by,
              '--br': star.br,
            } as CSSProperties;
            return (
              <span key={star.id} className="ap-kb-mascot-burst" style={style}>
                {star.isStar ? (
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M12 2L14.5 9.5L22 12L14.5 14.5L12 22L9.5 14.5L2 12L9.5 9.5L12 2Z" />
                  </svg>
                ) : (
                  <span className="ap-kb-mascot-burst-dot" />
                )}
              </span>
            );
          })}
        </div>

        {/* 角色与悬浮道具分层舞台（严格按 478:520 原图比例叠放，零坐标偏移） */}
        <div className="relative w-[248px] aspect-[478/520] flex items-center justify-center">
          {/* 主题自适应柔和光晕 */}
          <div className="ap-kb-mascot-aura" />

          {/* 外围装饰微星芒与原图独立悬浮道具层（带鼠标反向视差） */}
          <div ref={propsParallaxRef} className="pointer-events-none absolute inset-0 z-10">
            <img
              src={mascotNoteLeftImg}
              alt=""
              aria-hidden="true"
              draggable={false}
              className="ap-kb-mascot-layer ap-kb-mascot-note-left"
            />
            <img
              src={mascotNoteRightImg}
              alt=""
              aria-hidden="true"
              draggable={false}
              className="ap-kb-mascot-layer ap-kb-mascot-note-right"
            />
            <img
              src={mascotSparklesImg}
              alt=""
              aria-hidden="true"
              draggable={false}
              className="ap-kb-mascot-layer ap-kb-mascot-sparkles"
            />
            <img
              src={mascotStarTopImg}
              alt=""
              aria-hidden="true"
              draggable={false}
              className={`ap-kb-mascot-layer ap-kb-mascot-star-top ${isHappy ? 'is-visible' : ''}`}
            />
          </div>

          {/* 点击弹性跳动外框 */}
          <div
            key={bounceSeed}
            className={`relative w-full h-full ${bounceSeed > 0 ? 'ap-kb-mascot-bounce' : ''}`}
          >
            {/* 稳固底层：书桌 + 船锚电脑 + 咖啡杯 + 蓝毛衣身体 */}
            <img
              src={mascotBodyImg}
              alt={t.kbMascotAlt}
              draggable={false}
              className="ap-kb-mascot-layer ap-kb-mascot-drop"
            />

            {/* 动态敲键盘小手层：按打字节律平滑交替 */}
            <img
              src={mascotHandsBImg}
              alt=""
              aria-hidden="true"
              draggable={false}
              className="ap-kb-mascot-layer"
              style={{ opacity: typingAlt ? 1 : 0, transition: 'opacity 95ms ease' }}
            />

            {/* 咖啡杯口持续升腾的细腻动态热气 */}
            <svg
              viewBox="0 0 478 520"
              fill="none"
              aria-hidden="true"
              className="ap-kb-mascot-layer pointer-events-none"
            >
              <path
                d="M358 386 C351 372 365 358 358 344"
                stroke="currentColor"
                strokeWidth="3.2"
                strokeLinecap="round"
                className="ap-kb-mascot-steam ap-kb-mascot-steam-1"
              />
              <path
                d="M372 384 C366 370 379 356 372 342"
                stroke="currentColor"
                strokeWidth="2.6"
                strokeLinecap="round"
                className="ap-kb-mascot-steam ap-kb-mascot-steam-2"
              />
            </svg>

            {/* 独立可动可爱大脑袋层（绕颈部支点 61.7% 55.8% 自然摇摆、点头、看光标与切表情） */}
            <div className="ap-kb-mascot-head-pivot ap-kb-mascot-head-idle">
              <div ref={headFollowRef} className="ap-kb-mascot-head-pivot">
                <img
                  src={mascotHeadOpenImg}
                  alt=""
                  aria-hidden="true"
                  draggable={false}
                  className="ap-kb-mascot-layer ap-kb-mascot-drop"
                  style={{ opacity: activeHeadState === 'open' ? 1 : 0 }}
                />
                <img
                  src={mascotHeadBlinkImg}
                  alt=""
                  aria-hidden="true"
                  draggable={false}
                  className="ap-kb-mascot-layer ap-kb-mascot-drop"
                  style={{ opacity: activeHeadState === 'blink' ? 1 : 0 }}
                />
                <img
                  src={mascotHeadHappyImg}
                  alt=""
                  aria-hidden="true"
                  draggable={false}
                  className="ap-kb-mascot-layer ap-kb-mascot-drop"
                  style={{ opacity: activeHeadState === 'happy' ? 1 : 0 }}
                />
              </div>
            </div>
          </div>
        </div>

        {/* 角色正下方轻盈锚点状态胶囊 */}
        <div className="ap-kb-mascot-pill mt-1.5">
          <Anchor className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
          <span className="truncate">{statusText}</span>
          {hoveredDocTitle === null && (
            <span className="inline-flex items-center gap-[3px] shrink-0" aria-hidden="true">
              <span className="ap-kb-mascot-dot ap-kb-mascot-dot-1" />
              <span className="ap-kb-mascot-dot ap-kb-mascot-dot-2" />
              <span className="ap-kb-mascot-dot ap-kb-mascot-dot-3" />
            </span>
          )}
        </div>
      </div>

      {/* 下半区：仅在有最近编辑记录时展示轻盈去外框圆角卡片 */}
      {recentDocs.length > 0 && (
        <div className="ap-kb-recent-card w-full mt-4">
          <div className="flex items-center justify-between px-2 mb-1.5">
            <span
              className="text-[11.5px] font-semibold tracking-wide"
              style={{ color: 'var(--text-4)' }}
            >
              {t.kbRecentDocs}
            </span>
            <span
              className="text-[11px] transition-opacity duration-200"
              style={{
                color: 'var(--accent)',
                opacity: hoveredDocTitle !== null ? 1 : 0,
              }}
            >
              {t.kbMascotOpenHint}
            </span>
          </div>
          <div className="space-y-0.5">
            {recentDocs.map((doc) => (
              <button
                key={doc.relPath}
                type="button"
                onClick={() => onSelectDoc(doc.relPath)}
                onMouseEnter={() => handleRowMouseEnter(doc.title)}
                onMouseLeave={handleRowMouseLeave}
                className="ap-kb-recent-row w-full px-2.5 py-2 rounded-[10px] flex items-center gap-2.5 text-left ap-ease"
              >
                <FileText
                  className="w-3.5 h-3.5 shrink-0"
                  style={{ color: 'var(--accent)' }}
                />
                <span
                  className="text-[13px] font-medium truncate flex-1 min-w-0"
                  style={{ color: 'var(--text-1)' }}
                >
                  {doc.title}
                </span>
                {doc.parentPath && (
                  <span
                    className="text-[11.5px] truncate max-w-[140px] shrink-0"
                    style={{ color: 'var(--text-4)' }}
                  >
                    {doc.parentPath}
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
