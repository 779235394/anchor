import { useEffect, useRef, useState } from 'react';
import type { AccentColor } from '@/domain/types';
import {
  isWorkbenchReady,
  readBootVisualSnapshot,
  subscribeWorkbenchReady,
} from '@/services/startupSplash';

export interface StartupSplashOverlayProps {
  /** 是否由设置页触发的预览重播（重播态工作台已就绪，无需等待初始化） */
  isReplay?: boolean;
  /** 开场动画完整过渡结束后触发卸载 */
  onDone: () => void;
}

type RgbTuple = readonly [number, number, number];

interface SplashPalette {
  p1: RgbTuple;
  p2: RgbTuple;
  p3: RgbTuple;
  ink: RgbTuple;
}

interface GravityParticle {
  baseAngle: number;
  startR: number;
  burstR: number;
  size: number;
  colorIdx: 0 | 1 | 2;
  spin: number;
  delay: number;
}

/** 舒展慢赏节奏配置（引力汇聚 1.55s + 点亮定格赏味 0.42s + 三色棱镜舒展破界 1.35s，合计约 3.32s） */
const INTRO_DURATION_MS = 1550;
const HOLD_BEAT_MS = 420;
const REVEAL_DURATION_MS = 1350;
const REDUCED_FADE_MS = 200;

/** 与 src/styles/tokens.css 严格对齐的白瓷/曜石 × 四套强调色光学调色板 */
const SPLASH_PALETTES: Record<'light' | 'dark', Record<AccentColor, SplashPalette>> = {
  light: {
    blue: { p1: [0, 122, 255], p2: [124, 92, 240], p3: [14, 165, 233], ink: [17, 21, 30] },
    indigo: { p1: [88, 86, 214], p2: [168, 85, 247], p3: [56, 189, 248], ink: [17, 21, 30] },
    teal: { p1: [13, 148, 136], p2: [14, 165, 233], p3: [99, 102, 241], ink: [17, 21, 30] },
    graphite: { p1: [71, 85, 105], p2: [100, 116, 139], p3: [56, 189, 248], ink: [17, 21, 30] },
  },
  dark: {
    blue: { p1: [56, 160, 255], p2: [167, 139, 250], p3: [56, 215, 255], ink: [243, 246, 251] },
    indigo: { p1: [129, 140, 248], p2: [192, 132, 252], p3: [56, 189, 248], ink: [243, 246, 251] },
    teal: { p1: [45, 212, 191], p2: [56, 189, 248], p3: [167, 139, 250], ink: [243, 246, 251] },
    graphite: { p1: [186, 200, 220], p2: [148, 163, 184], p3: [96, 165, 250], ink: [243, 246, 251] },
  },
};

/** 组装 rgba 颜色字符串 */
function rgba(rgb: RgbTuple, alpha: number): string {
  const clamped = Math.max(0, Math.min(1, alpha));
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${clamped.toFixed(3)})`;
}

/** 区间归一化至 0..1 */
function segmentProgress(elapsed: number, start: number, duration: number): number {
  if (duration <= 0) return elapsed >= start ? 1 : 0;
  return Math.max(0, Math.min(1, (elapsed - start) / duration));
}

/** 三次缓出曲线 */
function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

/** 四次缓出曲线（破界扩张前中段饱满舒展，便于清晰呈现三色棱镜光环与星盘爆散层次） */
function easeOutQuart(t: number): number {
  return 1 - Math.pow(1 - t, 4);
}

/** 五次进出缓动（用于流光坍缩与玻璃扫光） */
function easeInOutQuint(t: number): number {
  if (t < 0.5) return 16 * t * t * t * t * t;
  return 1 - Math.pow(-2 * t + 2, 5) / 2;
}

/** 柔和弹性微回弹 */
function easeOutBack(t: number): number {
  const c1 = 1.45;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}

/** 生成确定性黄金角分布流光粒子，确保每次冷启动构图均衡高级 */
function createGravityParticles(count: number, maxR: number): GravityParticle[] {
  const list: GravityParticle[] = [];
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i += 1) {
    const frac = (i + 0.5) / count;
    const baseAngle = i * goldenAngle + (i % 3) * 0.27;
    const startR = maxR * (0.42 + (0.56 * ((i * 37) % 100)) / 100);
    const burstR = maxR * (0.68 + (0.52 * ((i * 53) % 100)) / 100);
    const size = 1.6 + ((i * 19) % 10) * 0.24;
    const colorIdx = (i % 3) as 0 | 1 | 2;
    const spin = (i % 2 === 0 ? 1 : -1) * (0.75 + (i % 5) * 0.16);
    const delay = frac * 0.22;
    list.push({ baseAngle, startR, burstR, size, colorIdx, spin, delay });
  }
  return list;
}

/** 读取当前根文档实时生效的主题与强调色，支持启动期间动态同步 */
function readLivePalette(): { isDark: boolean; palette: SplashPalette } {
  const root = document.documentElement;
  let isDark = root.dataset.theme === 'dark';
  if (root.dataset.theme !== 'light' && root.dataset.theme !== 'dark') {
    isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  }
  const rawAccent = root.dataset.accent;
  let accent: AccentColor = 'blue';
  if (
    rawAccent === 'blue' ||
    rawAccent === 'indigo' ||
    rawAccent === 'teal' ||
    rawAccent === 'graphite'
  ) {
    accent = rawAccent;
  }
  const themeKey = isDark ? 'dark' : 'light';
  return { isDark, palette: SPLASH_PALETTES[themeKey][accent] };
}

/** 清理施加在真实工作台主容器上的临时景深变换，避免影响 fixed / Portal 浮层定位 */
function clearAppShellFx(): void {
  const shell = document.getElementById('anchor-app-shell');
  if (!shell) return;
  shell.style.transform = '';
  shell.style.filter = '';
  shell.style.willChange = '';
}

/**
 * 桌面端主窗口冷启动「星盘引力融合」中心绽放开场覆盖层：
 * - 60 刻度精密星盘 + 四向光学准星 + 42 道螺旋流光坍缩汇聚 + 矢量锚点描边与玻璃扫光点亮图标+字标；
 * - 数据就绪后以三色棱镜光环 + 精密虚线余波 + 放射星屑从中心向四角破界展开真实工作台；
 * - 完整播放过渡结束后自动卸载释放 Canvas 显存与全部事件监听，遵循系统减弱动态效果降级。
 */
export function StartupSplashOverlay({ isReplay = false, onDone }: StartupSplashOverlayProps) {
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const dragStripRef = useRef<HTMLDivElement | null>(null);
  const ribbonRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const centerRef = useRef<HTMLDivElement | null>(null);
  const badgeShellRef = useRef<HTMLDivElement | null>(null);
  const badgeSheenRef = useRef<HTMLDivElement | null>(null);
  const logoImgRef = useRef<HTMLImageElement | null>(null);
  const anchorSvgRef = useRef<SVGSVGElement | null>(null);
  const wordmarkRef = useRef<HTMLDivElement | null>(null);
  const wordmarkMainRef = useRef<HTMLDivElement | null>(null);
  const workspaceSheenRef = useRef<HTMLDivElement | null>(null);
  const statusPillRef = useRef<HTMLDivElement | null>(null);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  const [zh, setZh] = useState<boolean>(() => {
    if (typeof document !== 'undefined' && document.documentElement.lang) {
      return document.documentElement.lang !== 'en';
    }
    return readBootVisualSnapshot().lang !== 'en';
  });

  // 监听根元素 lang 变更，兼容旧版本升级的英文用户在首次读盘完成后即时切换字标副标题
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const root = document.documentElement;
    const syncLang = () => {
      if (root.lang) {
        setZh(root.lang !== 'en');
      }
    };
    const observer = new MutationObserver(syncLang);
    observer.observe(root, { attributes: true, attributeFilter: ['lang'] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const backdrop = backdropRef.current;
    const dragStrip = dragStripRef.current;
    const ribbon = ribbonRef.current;
    const canvas = canvasRef.current;
    const center = centerRef.current;
    const badgeShell = badgeShellRef.current;
    const badgeSheen = badgeSheenRef.current;
    const logoImg = logoImgRef.current;
    const anchorSvg = anchorSvgRef.current;
    const wordmark = wordmarkRef.current;
    const wordmarkMain = wordmarkMainRef.current;
    const workspaceSheen = workspaceSheenRef.current;
    const statusPill = statusPillRef.current;
    if (
      !backdrop ||
      !dragStrip ||
      !ribbon ||
      !canvas ||
      !center ||
      !badgeShell ||
      !badgeSheen ||
      !logoImg ||
      !anchorSvg ||
      !wordmark ||
      !wordmarkMain ||
      !workspaceSheen ||
      !statusPill
    ) {
      onDoneRef.current();
      return;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      onDoneRef.current();
      return;
    }

    let finished = false;
    let rafId = 0;
    let readyFlag = isReplay || isWorkbenchReady();
    let revealStartTs: number | null = null;
    let shellPrewarmed = false;

    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const svgNodes = Array.from(
      anchorSvg.querySelectorAll<SVGGeometryElement>('circle, line, path'),
    );
    const svgLengths = svgNodes.map((el) => {
      const len = el.getTotalLength();
      el.style.strokeDasharray = `${len}`;
      el.style.strokeDashoffset = `${len}`;
      return len;
    });

    let canvasW = window.innerWidth;
    let canvasH = window.innerHeight;
    let cx = canvasW / 2;
    let cy = canvasH / 2;
    let maxR = Math.hypot(cx, cy) + 36;
    let particles = createGravityParticles(42, maxR);

    /** 同步 Canvas 分辨率与 Retina DPR */
    const syncCanvasSize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvasW = window.innerWidth;
      canvasH = window.innerHeight;
      cx = canvasW / 2;
      cy = canvasH / 2;
      maxR = Math.hypot(cx, cy) + 36;
      canvas.width = Math.round(canvasW * dpr);
      canvas.height = Math.round(canvasH * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      particles = createGravityParticles(42, maxR);
    };
    syncCanvasSize();

    /** 统一结束与彻底清理显存与临时变换 */
    const completeSplash = () => {
      if (finished) return;
      finished = true;
      cancelAnimationFrame(rafId);
      clearAppShellFx();
      canvas.width = 0;
      canvas.height = 0;
      onDoneRef.current();
    };

    const unsubReady = subscribeWorkbenchReady(() => {
      readyFlag = true;
    });

    window.addEventListener('resize', syncCanvasSize);

    // 系统开启「减弱动态效果」时优雅降级为克制的短淡出
    if (prefersReducedMotion) {
      logoImg.style.opacity = '1';
      logoImg.style.transform = 'scale(1)';
      anchorSvg.style.opacity = '0';
      center.style.opacity = '1';
      center.style.transform = 'scale(1)';
      wordmark.style.opacity = '1';
      wordmark.style.transform = 'translateY(0)';
      wordmarkMain.style.letterSpacing = '0.22em';

      const reducedStart = performance.now();
      let fadeStartTs: number | null = null;
      const tickReduced = (now: number) => {
        if (finished) return;
        const elapsed = now - reducedStart;
        if (readyFlag && elapsed >= 180) {
          if (fadeStartTs === null) {
            fadeStartTs = now;
            backdrop.style.pointerEvents = 'none';
            dragStrip.style.pointerEvents = 'none';
          }
          const fp = Math.min(1, (now - fadeStartTs) / REDUCED_FADE_MS);
          const alpha = 1 - easeOutCubic(fp);
          backdrop.style.opacity = String(alpha);
          center.style.opacity = String(alpha);
          if (fp >= 1) {
            completeSplash();
            return;
          }
        }
        rafId = requestAnimationFrame(tickReduced);
      };
      rafId = requestAnimationFrame(tickReduced);

      return () => {
        finished = true;
        cancelAnimationFrame(rafId);
        unsubReady();
        window.removeEventListener('resize', syncCanvasSize);
        clearAppShellFx();
      };
    }

    /** 应用中心径向挖空遮罩，让幕布从屏幕正中心向外柔滑散开 */
    const applyBackdropCutout = (radiusPx: number, featherPx: number) => {
      if (radiusPx <= 0) {
        backdrop.style.maskImage = 'none';
        backdrop.style.webkitMaskImage = 'none';
        return;
      }
      const inner = Math.max(0, radiusPx - featherPx);
      const outer = radiusPx + featherPx;
      const grad = `radial-gradient(circle at 50% 50%, transparent ${inner.toFixed(1)}px, rgba(0, 0, 0, 0.96) ${outer.toFixed(1)}px, #000 ${(outer + 10).toFixed(1)}px)`;
      backdrop.style.maskImage = grad;
      backdrop.style.webkitMaskImage = grad;
    };

    /** 绘制星盘引力融合光学层（60 刻度星盘 + 四向准星 + 42 螺旋粒子 + 三色棱镜破界波纹） */
    const drawAstrolabeGravityFrame = (
      introP: number,
      elapsedMs: number,
      holdPulse: number,
      revealP: number,
      isRevealing: boolean,
    ) => {
      const { isDark, palette: pal } = readLivePalette();
      const colors: readonly [RgbTuple, RgbTuple, RgbTuple] = [pal.p1, pal.p2, pal.p3];

      const lockP = easeOutCubic(Math.min(1, introP * 1.16));
      const burstP = isRevealing ? easeOutQuart(revealP) : 0;
      const astrolabeFade = isRevealing
        ? Math.max(0, 1 - revealP * 1.4)
        : easeOutCubic(Math.min(1, introP * 2.2));

      // 1) 精密星盘与四向光学准星骨架
      if (astrolabeFade > 0.01) {
        const slowSpin = elapsedMs * 0.00042;
        const outerRot = (1 - lockP) * -0.85 + slowSpin + burstP * 1.45;
        const innerRot = (1 - lockP) * 1.15 - slowSpin * 1.25 - burstP * 1.9;
        const outerR = 146 + (1 - lockP) * 74 + burstP * (maxR * 0.96);
        const innerR = 88 + (1 - lockP) * 34 + burstP * (maxR * 0.72);

        ctx.save();
        ctx.globalCompositeOperation = 'source-over';

        // 外圈 60 刻度星盘
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(outerRot);
        ctx.strokeStyle = rgba(pal.p1, astrolabeFade * (isDark ? 0.44 : 0.34));
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.arc(0, 0, outerR, 0, Math.PI * 2);
        ctx.stroke();

        for (let i = 0; i < 60; i += 1) {
          const ang = (i / 60) * Math.PI * 2;
          const isMajor = i % 5 === 0;
          const len = isMajor ? 9.5 : 4.2;
          let tickAlpha = 0.14;
          if (isMajor && isDark) {
            tickAlpha = 0.7;
          } else if (isMajor) {
            tickAlpha = 0.5;
          } else if (isDark) {
            tickAlpha = 0.2;
          }
          ctx.strokeStyle = rgba(isMajor ? pal.p1 : pal.ink, astrolabeFade * tickAlpha);
          ctx.lineWidth = isMajor ? 1.4 : 0.85;
          ctx.beginPath();
          ctx.moveTo(Math.cos(ang) * (outerR - len), Math.sin(ang) * (outerR - len));
          ctx.lineTo(Math.cos(ang) * outerR, Math.sin(ang) * outerR);
          ctx.stroke();
        }
        ctx.restore();

        // 内圈四段反向弧形轨道
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(innerRot);
        for (let s = 0; s < 4; s += 1) {
          const startAng = s * (Math.PI / 2) + 0.24;
          const endAng = startAng + Math.PI / 2 - 0.48;
          ctx.strokeStyle = rgba(
            s % 2 === 0 ? pal.p1 : pal.p3,
            astrolabeFade * (isDark ? 0.68 : 0.5),
          );
          ctx.lineWidth = 1.7;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.arc(0, 0, innerR, startAng, endAng);
          ctx.stroke();
        }
        ctx.restore();

        // 四向锁焦准星
        const bracketDist = 74 + (1 - lockP) * 56 + burstP * 240;
        const bracketLen = 13;
        ctx.strokeStyle = rgba(pal.p1, astrolabeFade * (isDark ? 0.86 : 0.72));
        ctx.lineWidth = 1.9;
        ctx.lineCap = 'round';
        const dirs: readonly [number, number][] = [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ];
        for (const [dx, dy] of dirs) {
          ctx.beginPath();
          ctx.moveTo(cx + dx * bracketDist, cy + dy * bracketDist);
          ctx.lineTo(cx + dx * (bracketDist + bracketLen), cy + dy * (bracketDist + bracketLen));
          ctx.stroke();
        }
        ctx.restore();
      }

      // 2) 粒子汇聚落锚 / 棱镜破界爆散光学层
      ctx.save();
      ctx.globalCompositeOperation = isDark ? 'lighter' : 'source-over';

      if (!isRevealing) {
        const convergeP = segmentProgress(introP, 0, 0.7);
        for (const pt of particles) {
          const localP = segmentProgress(convergeP, pt.delay, 1 - pt.delay);
          if (localP <= 0 || localP >= 1) continue;
          const eased = easeInOutQuint(localP);
          const prevEased = Math.max(0, eased - 0.11);
          const r = pt.startR * (1 - eased) + 22 * eased;
          const prevR = pt.startR * (1 - prevEased) + 22 * prevEased;
          const angle = pt.baseAngle + pt.spin * (1 - eased) * 1.1;
          const prevAngle = pt.baseAngle + pt.spin * (1 - prevEased) * 1.1;

          const x = cx + Math.cos(angle) * r;
          const y = cy + Math.sin(angle) * r;
          const px = cx + Math.cos(prevAngle) * prevR;
          const py = cy + Math.sin(prevAngle) * prevR;

          const alpha = Math.sin(localP * Math.PI) * (isDark ? 0.92 : 0.76);
          const col = colors[pt.colorIdx];
          const grad = ctx.createLinearGradient(px, py, x, y);
          grad.addColorStop(0, rgba(col, 0));
          grad.addColorStop(1, rgba(col, alpha));
          ctx.strokeStyle = grad;
          ctx.lineWidth = pt.size;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(x, y);
          ctx.stroke();

          ctx.fillStyle = rgba(col, alpha * 1.1);
          ctx.beginPath();
          ctx.arc(x, y, pt.size * 0.68, 0, Math.PI * 2);
          ctx.fill();
        }

        // 粒子汇合刹那的双层极光谐波涟漪
        const impactBase = segmentProgress(introP, 0.56, 0.44);
        if (impactBase > 0) {
          for (let k = 0; k < 2; k += 1) {
            const rp = segmentProgress(impactBase, k * 0.2, 1 - k * 0.2);
            if (rp <= 0) continue;
            const re = easeOutCubic(rp);
            const rad = 48 + re * (132 + k * 34);
            const alpha = (1 - re) * (isDark ? 0.62 : 0.46);
            ctx.strokeStyle = rgba(colors[k], alpha);
            ctx.lineWidth = 1.9 - k * 0.5;
            ctx.beginPath();
            ctx.arc(cx, cy, rad, 0, Math.PI * 2);
            ctx.stroke();
          }
        }

        // 锚心柔光能量晕
        const glowR = 112 + holdPulse * 26;
        const glowAlpha =
          easeOutCubic(introP) * (isDark ? 0.4 : 0.26) * (0.85 + holdPulse * 0.25);
        const g = ctx.createRadialGradient(cx, cy, 12, cx, cy, glowR);
        g.addColorStop(0, rgba(pal.p1, glowAlpha));
        g.addColorStop(0.55, rgba(pal.p2, glowAlpha * 0.42));
        g.addColorStop(1, rgba(pal.p3, 0));
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(cx, cy, glowR, 0, Math.PI * 2);
        ctx.fill();
      } else {
        const mainR = burstP * (maxR + 36);

        // 柔光拖尾波前
        const bandAlpha =
          Math.sin(Math.min(1, revealP * 1.15) * Math.PI) * (isDark ? 0.32 : 0.22);
        if (bandAlpha > 0.005 && mainR > 12) {
          const innerBand = Math.max(0, mainR - 70);
          const bandGrad = ctx.createRadialGradient(cx, cy, innerBand, cx, cy, mainR + 18);
          bandGrad.addColorStop(0, rgba(pal.p1, 0));
          bandGrad.addColorStop(0.62, rgba(pal.p2, bandAlpha * 0.52));
          bandGrad.addColorStop(0.88, rgba(pal.p1, bandAlpha));
          bandGrad.addColorStop(1, rgba(pal.p3, 0));
          ctx.fillStyle = bandGrad;
          ctx.beginPath();
          ctx.arc(cx, cy, mainR + 18, 0, Math.PI * 2);
          ctx.fill();
        }

        // 三色错位棱镜色散光环
        const ringFade =
          revealP < 0.1 ? revealP / 0.1 : Math.max(0, 1 - (revealP - 0.1) / 0.82);
        const ringSpecs: readonly { offset: number; col: RgbTuple; width: number; a: number }[] = [
          { offset: 0, col: pal.p1, width: 2.5, a: 0.92 },
          { offset: -11, col: pal.p2, width: 1.6, a: 0.66 },
          { offset: 8, col: pal.p3, width: 1.3, a: 0.6 },
        ];
        for (const spec of ringSpecs) {
          const r = mainR + spec.offset;
          if (r <= 4 || ringFade <= 0.01) continue;
          ctx.strokeStyle = rgba(spec.col, spec.a * ringFade * (isDark ? 1 : 0.85));
          ctx.lineWidth = spec.width;
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.stroke();
        }

        // 精密虚线轨道余波
        if (mainR > 28 && ringFade > 0.02) {
          ctx.strokeStyle = rgba(pal.p3, ringFade * 0.45);
          ctx.lineWidth = 1.1;
          ctx.setLineDash([7, 11]);
          ctx.beginPath();
          ctx.arc(cx, cy, mainR - 22, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // 向四角放射飞散的轻盈流光星屑
        const burstAlphaGlobal = Math.max(0, 1 - revealP * 1.18);
        if (burstAlphaGlobal > 0.01) {
          for (const pt of particles) {
            const bEased = easeOutQuart(Math.min(1, revealP * 1.06));
            const prevEased = Math.max(0, bEased - 0.085);
            const r = 36 + pt.burstR * bEased;
            const prevR = 36 + pt.burstR * prevEased;
            const angle = pt.baseAngle - pt.spin * bEased * 0.24;
            const x = cx + Math.cos(angle) * r;
            const y = cy + Math.sin(angle) * r;
            const px = cx + Math.cos(angle) * prevR;
            const py = cy + Math.sin(angle) * prevR;
            const col = colors[pt.colorIdx];
            const a = burstAlphaGlobal * (isDark ? 0.82 : 0.64);
            const grad = ctx.createLinearGradient(px, py, x, y);
            grad.addColorStop(0, rgba(col, 0));
            grad.addColorStop(1, rgba(col, a));
            ctx.strokeStyle = grad;
            ctx.lineWidth = pt.size * 0.88;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(px, py);
            ctx.lineTo(x, y);
            ctx.stroke();
          }
        }
      }
      ctx.restore();
    };

    const startTs = performance.now();

    const tick = (now: number) => {
      if (finished) return;
      const elapsed = now - startTs;
      ctx.clearRect(0, 0, canvasW, canvasH);

      // 背景极光丝带缓旋
      const ribbonRot = (elapsed / 42) % 360;
      ribbon.style.transform = `translate(-50%, -50%) rotate(${ribbonRot.toFixed(1)}deg)`;

      // 当第一拍与定格赏味拍均播完且主工作台已就绪时，锁定破界起始时刻
      if (revealStartTs === null && elapsed >= INTRO_DURATION_MS + HOLD_BEAT_MS && readyFlag) {
        revealStartTs = now;
      }

      const introP = Math.min(1, elapsed / INTRO_DURATION_MS);

      // 徽章边缘极光晕随汇合高潮增亮
      const glowBoost = revealStartTs !== null ? 1 : segmentProgress(introP, 0.5, 0.4);
      badgeShell.style.boxShadow = `0 22px ${(48 + glowBoost * 24).toFixed(0)}px color-mix(in srgb, var(--accent) ${(28 + glowBoost * 22).toFixed(0)}%, rgba(15, 23, 42, 0.24)), 0 4px 16px rgba(15, 23, 42, 0.14)`;

      if (revealStartTs === null) {
        const inHold = elapsed > INTRO_DURATION_MS;
        const holdElapsed = Math.max(0, elapsed - INTRO_DURATION_MS);
        const holdPulse = inHold ? Math.sin((holdElapsed / 900) * Math.PI * 2) * 0.5 + 0.5 : 0;

        // 仅在定格赏味拍结束后数据仍未就绪时才柔和提示载入中
        if (elapsed > INTRO_DURATION_MS + HOLD_BEAT_MS + 200) {
          statusPill.style.opacity = '1';
        }

        // 中心徽章：矢量锚点描边同步汇聚，抵达高潮拍微弹性共振点亮应用图标
        const shellIn = easeOutBack(segmentProgress(introP, 0, 0.45));
        const impactBump = Math.sin(segmentProgress(introP, 0.54, 0.28) * Math.PI) * 0.055;
        center.style.opacity = String(easeOutCubic(segmentProgress(introP, 0, 0.3)));
        const baseScale = 0.78 + 0.22 * shellIn + impactBump + holdPulse * 0.024;
        center.style.transform = `scale(${baseScale.toFixed(4)})`;

        const drawP = easeInOutQuint(segmentProgress(introP, 0.06, 0.5));
        for (let i = 0; i < svgNodes.length; i += 1) {
          svgNodes[i].style.strokeDashoffset = `${(svgLengths[i] * (1 - drawP)).toFixed(2)}`;
        }
        const morphP = easeOutCubic(segmentProgress(introP, 0.54, 0.34));
        logoImg.style.opacity = String(morphP);
        logoImg.style.transform = `scale(${(0.84 + 0.16 * morphP).toFixed(4)})`;
        anchorSvg.style.opacity = String(1 - morphP);

        // 徽章斜向镜面扫光
        const sheenP = segmentProgress(introP, 0.52, 0.42);
        if (sheenP > 0 && sheenP < 1) {
          const sx = -140 + easeInOutQuint(sheenP) * 280;
          badgeSheen.style.transform = `translateX(${sx.toFixed(1)}%)`;
          badgeSheen.style.opacity = String((Math.sin(sheenP * Math.PI) * 0.92).toFixed(3));
        } else {
          badgeSheen.style.opacity = '0';
        }

        // 品牌字标收紧字距优雅落位
        const wmP = easeOutCubic(segmentProgress(introP, 0.36, 0.5));
        wordmark.style.opacity = String(wmP);
        wordmark.style.transform = `translateY(${((1 - wmP) * 10).toFixed(2)}px)`;
        const ls = 0.34 - 0.12 * wmP;
        wordmarkMain.style.letterSpacing = `${ls.toFixed(3)}em`;

        // 在幕布完全遮盖期间提前预热主工作台 GPU 合成层，避免破界首帧光栅化卡顿
        if (!shellPrewarmed && readyFlag && introP >= 0.72) {
          const shell = document.getElementById('anchor-app-shell');
          if (shell) {
            shell.style.willChange = 'transform, filter';
            shell.style.transform = 'scale(0.955)';
            shell.style.filter = 'blur(4px)';
            shellPrewarmed = true;
          }
        }

        drawAstrolabeGravityFrame(introP, elapsed, holdPulse, 0, false);
      } else {
        statusPill.style.opacity = '0';
        const revealP = Math.min(1, (now - revealStartTs) / REVEAL_DURATION_MS);

        // 尾声提前同步放开幕布与顶部拖拽条点击穿透，避免拦截顶栏操作
        if (revealP > 0.72) {
          backdrop.style.pointerEvents = 'none';
          dragStrip.style.pointerEvents = 'none';
        }

        // 极光幕布自屏幕正中心向外舒展径向挖空展开
        const spread = easeOutQuart(revealP);
        const feather = Math.max(24, maxR * 0.055);
        applyBackdropCutout(spread * (maxR + feather), feather);

        if (revealP > 0.82) {
          backdrop.style.opacity = String(1 - (revealP - 0.82) / 0.18);
        }

        // 中心徽章化作光能柔和绽放消融
        const logoP = Math.min(1, revealP / 0.52);
        const logoEased = easeOutCubic(logoP);
        center.style.opacity = String(1 - logoEased);
        center.style.transform = `scale(${(1 + 0.28 * logoEased).toFixed(4)})`;
        center.style.filter = `blur(${(logoEased * 8).toFixed(2)}px)`;

        // 底层真实工作台景深清晰落位（完结时自动彻底清除避免破坏 fixed 弹窗定位）
        const shell = document.getElementById('anchor-app-shell');
        if (shell) {
          const wsP = easeOutCubic(Math.min(1, revealP / 0.86));
          const blurPx = Math.max(0, (1 - Math.min(1, revealP / 0.58)) * 4);
          shell.style.willChange = 'transform, filter';
          shell.style.transform = `scale(${(0.955 + 0.045 * wsP).toFixed(4)})`;
          shell.style.filter = blurPx > 0.08 ? `blur(${blurPx.toFixed(2)}px)` : 'none';
        }

        // 揭幕中后段一道轻柔斜向玻璃高光掠过整个工作台
        const wsSheenP = segmentProgress(revealP, 0.22, 0.72);
        if (wsSheenP > 0 && wsSheenP < 1) {
          const { isDark } = readLivePalette();
          const x = -110 + easeInOutQuint(wsSheenP) * 230;
          const alpha = Math.sin(wsSheenP * Math.PI) * (isDark ? 0.22 : 0.38);
          workspaceSheen.style.transform = `translateX(${x.toFixed(1)}%)`;
          workspaceSheen.style.opacity = String(alpha.toFixed(3));
        } else {
          workspaceSheen.style.opacity = '0';
        }

        drawAstrolabeGravityFrame(1, elapsed, 0, revealP, true);

        if (revealP >= 1) {
          completeSplash();
          return;
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);

    return () => {
      finished = true;
      cancelAnimationFrame(rafId);
      unsubReady();
      window.removeEventListener('resize', syncCanvasSize);
      canvas.width = 0;
      canvas.height = 0;
      clearAppShellFx();
    };
  }, [isReplay]);

  return (
    <div className="ap-splash-root" aria-hidden="true">
      {/* 极光幕布（完整过渡至工作台显现，不拦截标题栏拖拽） */}
      <div ref={backdropRef} className="ap-splash-backdrop">
        <div ref={ribbonRef} className="ap-splash-aurora-ribbon" />
      </div>

      {/* 顶部标题栏拖拽条（保留 macOS Overlay 标题栏与窗口拖动体验，揭幕尾声自动穿透） */}
      <div
        ref={dragStripRef}
        data-tauri-drag-region="deep"
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          height: '38px',
          pointerEvents: 'auto',
          zIndex: 6,
        }}
      />

      {/* 揭幕瞬间的斜向玻璃扫光层 */}
      <div ref={workspaceSheenRef} className="ap-splash-workspace-sheen" />

      {/* Retina 精密星盘与粒子破界 Canvas */}
      <canvas ref={canvasRef} className="ap-splash-canvas" />

      {/* 屏幕正中心立体玻璃徽章与品牌字标 */}
      <div className="ap-splash-center-stage">
        <div ref={centerRef} className="ap-splash-center">
          <div ref={badgeShellRef} className="ap-splash-badge-shell">
            <div className="ap-splash-badge-inner">
              <img
                ref={logoImgRef}
                src={`${import.meta.env.BASE_URL}app-icon.png`}
                alt="Anchor"
                draggable={false}
                className="ap-splash-logo-img"
              />
              <svg
                ref={anchorSvgRef}
                className="ap-splash-anchor-svg"
                viewBox="0 0 48 48"
                aria-hidden="true"
              >
                <circle cx="24" cy="11" r="4" />
                <line x1="24" y1="15" x2="24" y2="39" />
                <line x1="16" y1="22" x2="32" y2="22" />
                <path d="M11 29 C11 36.2 16.8 40 24 40 C31.2 40 37 36.2 37 29" />
              </svg>
              <div ref={badgeSheenRef} className="ap-splash-badge-sheen" />
            </div>
          </div>

          <div ref={wordmarkRef} className="ap-splash-wordmark">
            <div ref={wordmarkMainRef} className="ap-splash-wordmark-main">
              ANCHOR
            </div>
            <div className="ap-splash-wordmark-sub">
              {zh ? '锚定专注 · 秩序自生' : 'Focus Anchored · Order Unfolded'}
            </div>
          </div>
        </div>
      </div>

      {/* 当大工作区首次读盘超过慢赏第一拍时柔和提示状态 */}
      <div ref={statusPillRef} className="ap-splash-status-pill">
        {zh ? '正在载入工作区…' : 'Loading workspace…'}
      </div>
    </div>
  );
}
