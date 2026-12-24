import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MutableRefObject,
} from 'react';
import {
  BookOpen,
  FilePlus,
  FolderOpen,
  Maximize2,
  Minus,
  PanelLeftOpen,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { EmptyState } from '@/components/EmptyState';
import { PlanetOrbitIcon } from '@/components/docEditor/DocTabsBar';
import { buildRootDisplayNameMap, type DocRootInfo } from '@/domain/docRoots';
import {
  MAX_PLANET_ZOOM,
  MIN_PLANET_ZOOM,
  buildPlanetLayoutNodes,
  computeArcControlPoint,
  computeFitAllCamera,
  computeGalaxyAnchors,
  computePlanetVisualScale,
  doesLabelBoxOverlap,
  sampleQuadraticBezier,
  screenToWorld,
  seededNoise,
  stepPlanetLayout,
  worldToScreen,
  type KnowledgeGraphPayload,
  type PlanetArchetype,
  type PlanetCameraState,
  type PlanetGalaxyAnchor,
  type PlanetLabelBox,
  type PlanetLayoutNode,
} from '@/domain/knowledgeGraph';
import { getDict } from '@/i18n';
import { isTauriRuntime } from '@/services/storage';

/** 跨页签切换保留的知识星球会话级视口与布局缓存 */
export interface PlanetViewMemory {
  camera: PlanetCameraState | null;
  nodes: Map<string, PlanetLayoutNode>;
  hideOrphans: boolean;
  ambientMotion: boolean | null;
  /** 当前单击锁定选中的星球虚拟路径（跨页签切回时保持选中关系网） */
  selectedPath?: string | null;
  /** 布局算法代数标记（布局参数升级或热更新后自动失效旧拥挤坐标） */
  layoutEpoch?: number;
}

const PLANET_LAYOUT_EPOCH = 2;

/** 预解析的 RGB 颜色三元组（杜绝帧循环内重复执行字符串与正则解析） */
interface RgbTuple {
  r: number;
  g: number;
  b: number;
}

/** 单个星系或天体色系的预计算高频样式集合 */
interface PrecomputedColorStyle {
  key: string;
  hex: string;
  rgb: RgbTuple;
  nebulaInner: string;
  nebulaMid: string;
  nebulaHoverInner: string;
  nebulaHoverMid: string;
  nebulaZero: string;
  crownStroke: string;
  crownHoverStroke: string;
  edgeStroke: string;
  particleFill: string;
  ringBack: string;
  ringFront: string;
  ringFrontHi: string;
  ringOuterBack: string;
  ringOuterFront: string;
  ringOrb: string;
  moonOrbit: string;
}

/** 预解析的主题调色板快照 */
interface PlanetThemePalette {
  key: string;
  isDark: boolean;
  isPurePrint: boolean;
  accent: string;
  sky: string;
  green: string;
  red: string;
  text1: string;
  text2: string;
  text3: string;
  text4: string;
  canvas: string;
  line: string;
  cardBg: string;
  labelPill: string;
  shadowRgb: RgbTuple;
  dustRgb: RgbTuple;
  reticleStroke: string;
  dimEdgeStroke: string;
  galaxyColors: string[];
  galaxyStyles: PrecomputedColorStyle[];
  pdfStyle: PrecomputedColorStyle;
}

/** 离屏预烘焙的单颗立体星球高清贴图 */
interface PlanetBodySprite {
  canvas: HTMLCanvasElement;
  pad: number;
  qRadius: number;
}

/** 离屏贴图纹理固定采样倍率（兼顾高分屏放大锐度与极低显存占用） */
const SPRITE_DPR = 2;
/** 离屏球体贴图最大缓存条目数 */
const MAX_BODY_SPRITES = 128;
/** 文本测量宽度最大缓存条目数 */
const MAX_TEXT_WIDTH_CACHE = 4096;
/** 常态航线每批次合并绘制的最大条数（兼顾减少状态切换与局部光栅化包围盒大小） */
const EDGE_BATCH_SIZE = 48;
/** 常态航线流光粒子的最大同时绘制数量 */
const MAX_IDLE_PARTICLES = 48;
/** 超大规模星图在全景概览态下的常态背景航线最大绘制预算（悬停/选中或放大局部时 100% 完整绘制） */
const MAX_IDLE_RENDERED_EDGES = 1100;
/** 单帧屏幕可读标题最大放置数量（超大规模节点下避免无效碰撞扫描） */
const MAX_VISIBLE_LABELS = 72;
/** 极远景微星切换为同色批量圆点的屏幕像素半径阈值（放大至该阈值以上无缝切回高清立体贴图） */
const FAR_LOD_DOT_SCREEN_RADIUS = 3.3;

/** 解析 CSS 颜色字符串（hex / rgb / rgba）为 RGB 三元组（仅在主题初始化或切换时调用） */
function parseColorToRgb(colorStr: string): RgbTuple {
  const clean = colorStr.trim();
  if (clean.startsWith('#')) {
    let hex = clean.slice(1);
    if (hex.length === 3) {
      hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
    }
    if (hex.length >= 6) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
      };
    }
  }
  const rgbMatch = clean.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgbMatch) {
    return {
      r: Number(rgbMatch[1]),
      g: Number(rgbMatch[2]),
      b: Number(rgbMatch[3]),
    };
  }
  return { r: 160, g: 180, b: 196 };
}

/** 基于已解析的 RGB 三元组按明暗偏移输出 rgba 字符串（纯数值运算，零字符串解析） */
function formatShadedRgb(rgb: RgbTuple, shift: number, alpha: number): string {
  let r = rgb.r;
  let g = rgb.g;
  let b = rgb.b;
  if (shift > 0) {
    r = Math.round(r + (255 - r) * shift);
    g = Math.round(g + (255 - g) * shift);
    b = Math.round(b + (255 - b) * shift);
  } else if (shift < 0) {
    const k = 1 + shift;
    r = Math.round(r * k);
    g = Math.round(g * k);
    b = Math.round(b * k);
  }
  const clamp = (v: number) => Math.max(0, Math.min(255, v));
  return `rgba(${clamp(r)}, ${clamp(g)}, ${clamp(b)}, ${alpha})`;
}

/** 为指定基础色预生成全套高频绘制颜色令牌 */
function buildPrecomputedColorStyle(key: string, hex: string): PrecomputedColorStyle {
  const rgb = parseColorToRgb(hex);
  return {
    key,
    hex,
    rgb,
    nebulaInner: formatShadedRgb(rgb, 0.1, 0.086),
    nebulaMid: formatShadedRgb(rgb, 0, 0.036),
    nebulaHoverInner: formatShadedRgb(rgb, 0.1, 0.04),
    nebulaHoverMid: formatShadedRgb(rgb, 0, 0.017),
    nebulaZero: formatShadedRgb(rgb, 0, 0),
    crownStroke: formatShadedRgb(rgb, 0.15, 0.36),
    crownHoverStroke: formatShadedRgb(rgb, 0.15, 0.16),
    edgeStroke: formatShadedRgb(rgb, 0.04, 0.27),
    particleFill: formatShadedRgb(rgb, 0.45, 0.58),
    ringBack: formatShadedRgb(rgb, 0.32, 0.34),
    ringFront: formatShadedRgb(rgb, 0.32, 0.62),
    ringFrontHi: formatShadedRgb(rgb, 0.32, 0.82),
    ringOuterBack: formatShadedRgb(rgb, 0.48, 0.2),
    ringOuterFront: formatShadedRgb(rgb, 0.48, 0.42),
    ringOrb: formatShadedRgb(rgb, 0.65, 0.95),
    moonOrbit: formatShadedRgb(rgb, 0.25, 0.22),
  };
}

/** 读取当前诗境主题并预解析全部画布绘制颜色令牌 */
function readPlanetThemePalette(): PlanetThemePalette {
  const root = document.documentElement;
  const styles = getComputedStyle(root);
  const get = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback;
  const isDark = root.getAttribute('data-theme') === 'dark';
  const isPurePrint = root.getAttribute('data-skin') === 'pure-print';
  const skin = root.getAttribute('data-skin') || 'default';
  const accentAttr = root.getAttribute('data-accent') || 'default';

  const accent = get('--accent', isDark ? '#DDA95E' : '#8F6A28');
  const sky = get('--status-sky', isDark ? '#66BBE2' : '#2579A3');
  const green = get('--status-green', isDark ? '#52C991' : '#1F9960');
  const text1 = get('--text-1', isDark ? '#F0F5F9' : '#0F232B');
  const text2 = get('--text-2', isDark ? '#B4C4D1' : '#435B65');
  const text3 = get('--text-3', isDark ? '#7E93A4' : '#647B84');
  const text4 = get('--text-4', isDark ? '#526676' : '#92A6AE');
  const canvas = get('--canvas', isDark ? '#131C24' : '#E3ECEF');
  const line = get('--line', isDark ? '#2C3D4D' : '#CBD9DE');
  const red = get('--status-red', isDark ? '#EA766E' : '#CF4340');
  const cardBg = get('--bg-card-solid', isDark ? '#1B2530' : '#F6F9F9');
  const labelPill = get('--thick', isDark ? 'rgba(27,39,51,0.88)' : 'rgba(248,252,253,0.90)');

  const shadowHex = isDark ? '#050A10' : '#1A2D38';
  const dustHex = isDark ? text2 : text3;
  const lineRgb = parseColorToRgb(line);
  // 独立 8 色高辨识度天体光谱（避免 --accent 与 --status-sky 撞色导致不同星系同色难辨）
  let galaxyColors: string[];
  if (isPurePrint) {
    galaxyColors = [
      '#2E2E2E',
      '#3B596A',
      '#6E532C',
      '#3F614E',
      '#5F496E',
      '#73483B',
      '#3D4E70',
      '#586138',
    ];
  } else if (isDark) {
    galaxyColors = [
      '#E2AC58', // 星系 0：琥珀黄铜（主工作区）
      '#5BB8E6', // 星系 1：苍穹青蓝
      '#4EC994', // 星系 2：翡翠碧绿
      '#A888EC', // 星系 3：暮山星紫
      '#EC885E', // 星系 4：丹砂赤橙
      '#7698F2', // 星系 5：青金靛蓝
      '#E67AA8', // 星系 6：绛梅玫瑰
      '#A6C656', // 星系 7：竹青橄榄
    ];
  } else {
    galaxyColors = [
      '#BA7E22', // 星系 0：琥珀黄铜（主工作区）
      '#2378A6', // 星系 1：深海青蓝
      '#1D8F63', // 星系 2：翡翠松绿
      '#7753B5', // 星系 3：暮山紫晶
      '#C86035', // 星系 4：丹砂珊瑚
      '#395AB8', // 星系 5：青金靛蓝
      '#B54877', // 星系 6：绛梅玫瑰
      '#6B8626', // 星系 7：竹青橄榄
    ];
  }
  const galaxyStyles = galaxyColors.map((hex, idx) => buildPrecomputedColorStyle(`g${idx}`, hex));
  const pdfStyle = buildPrecomputedColorStyle('pdf', red);

  return {
    key: `${skin}|${isDark ? 'd' : 'l'}|${accentAttr}|${accent}|${sky}|${canvas}|${galaxyColors[0]}|${galaxyColors[1]}`,
    isDark,
    isPurePrint,
    accent,
    sky,
    green,
    red,
    text1,
    text2,
    text3,
    text4,
    canvas,
    line,
    cardBg,
    labelPill,
    shadowRgb: parseColorToRgb(shadowHex),
    dustRgb: parseColorToRgb(dustHex),
    reticleStroke: isDark ? 'rgba(170, 210, 236, 0.065)' : 'rgba(28, 68, 86, 0.075)',
    dimEdgeStroke: formatShadedRgb(lineRgb, 0, 0.14),
    galaxyColors,
    galaxyStyles,
    pdfStyle,
  };
}

/** 预生成分入 3 个闪烁批次的深空视差微星尘（将每帧 110 次 draw call 压缩为 3 次） */
const STARFIELD_BUCKETS = (() => {
  const buckets: Array<
    Array<{ x: number; y: number; size: number; depth: number }>
  > = [[], [], []];
  for (let i = 0; i < 108; i += 1) {
    buckets[i % 3].push({
      x: (seededNoise(i * 3 + 1) - 0.5) * 2400,
      y: (seededNoise(i * 3 + 2) - 0.5) * 1600,
      size: 0.65 + seededNoise(i * 3 + 3) * 1.25,
      depth: 0.18 + seededNoise(i * 7 + 5) * 0.55,
    });
  }
  return buckets;
})();

/** 构造知识星球节点在悬浮胶囊内的天体形态描述文案 */
function resolveArchetypeText(node: PlanetLayoutNode, zh: boolean): string {
  if (node.isPdf) {
    return zh ? 'PDF 晶核星' : 'PDF Archive Crystal';
  }
  if (node.planetArchetype === 'gas-giant') {
    return zh ? '气态星环枢纽星' : 'Ringed Hub Giant';
  }
  if (node.planetArchetype === 'terrestrial') {
    return zh ? '伴星海洋行星' : 'Orbital Doc Planet';
  }
  return zh ? '岩石小行星' : 'Asteroid Note';
}

/** 沿二次贝塞尔航线末端切线方向绘制精密燕尾微箭头 */
function drawSwallowtailArrow(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  cx: number,
  cy: number,
  x1: number,
  y1: number,
  targetRadius: number,
  color: string,
) {
  const chord = Math.hypot(x1 - x0, y1 - y0) || 1;
  const stopRatio = Math.max(0.52, 1 - (targetRadius + 6) / chord);
  const tip = sampleQuadraticBezier(x0, y0, cx, cy, x1, y1, stopRatio);
  const len = 8;
  const wing = 3.5;
  const bx = tip.x - tip.ux * len;
  const by = tip.y - tip.uy * len;
  const nx = tip.x - tip.ux * (len * 0.72);
  const ny = tip.y - tip.uy * (len * 0.72);

  ctx.beginPath();
  ctx.moveTo(tip.x, tip.y);
  ctx.lineTo(bx - tip.uy * wing, by + tip.ux * wing);
  ctx.lineTo(nx, ny);
  ctx.lineTo(bx + tip.uy * wing, by - tip.ux * wing);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

/** 获取或预烘焙带立体明暗面的微型伴星离屏贴图（彻底免除每帧伴星径向渐变分配） */
function getOrCreateMoonSprite(
  cache: Map<string, HTMLCanvasElement>,
  style: PrecomputedColorStyle,
  shadowRgb: RgbTuple,
): HTMLCanvasElement {
  const existing = cache.get(style.key);
  if (existing) return existing;

  const logicalSize = 16;
  const center = logicalSize / 2;
  const r = 6;
  const c = document.createElement('canvas');
  c.width = logicalSize * SPRITE_DPR;
  c.height = logicalSize * SPRITE_DPR;
  const sctx = c.getContext('2d');
  if (sctx) {
    sctx.scale(SPRITE_DPR, SPRITE_DPR);
    const g = sctx.createRadialGradient(
      center - r * 0.35,
      center - r * 0.35,
      r * 0.1,
      center,
      center,
      r * 1.2,
    );
    g.addColorStop(0, 'rgba(255, 255, 255, 0.92)');
    g.addColorStop(0.45, formatShadedRgb(style.rgb, 0.35, 0.95));
    g.addColorStop(1, formatShadedRgb(shadowRgb, 0, 0.9));
    sctx.beginPath();
    sctx.arc(center, center, r, 0, Math.PI * 2);
    sctx.fillStyle = g;
    sctx.fill();
  }
  cache.set(style.key, c);
  return c;
}

/** 获取或预烘焙单颗三维立体星球本体贴图（外大气辉光 + 球内裁剪漫反射 + 静态肌理 + 新月暗部 + 菲涅尔亮弧） */
function getOrCreatePlanetBodySprite(params: {
  cache: Map<string, PlanetBodySprite>;
  archetype: PlanetArchetype;
  hasRing: boolean;
  qRadius: number;
  style: PrecomputedColorStyle;
  shadowRgb: RgbTuple;
  isPurePrint: boolean;
  isFocus: boolean;
}): PlanetBodySprite {
  const { cache, archetype, hasRing, qRadius, style, shadowRgb, isPurePrint, isFocus } = params;
  const spriteKey = `${archetype}:${hasRing ? 1 : 0}:${style.key}:${qRadius}:${isFocus ? 1 : 0}:${isPurePrint ? 1 : 0}`;
  const hit = cache.get(spriteKey);
  if (hit) return hit;

  if (cache.size >= MAX_BODY_SPRITES) {
    cache.clear();
  }

  const r = qRadius;
  const atmoMult = isFocus ? 1.85 : 1.52;
  const pad = Math.ceil(r * (isPurePrint ? 1.15 : atmoMult)) + 2;
  const logicalSize = pad * 2;
  const c = document.createElement('canvas');
  c.width = logicalSize * SPRITE_DPR;
  c.height = logicalSize * SPRITE_DPR;
  const sctx = c.getContext('2d');

  if (sctx) {
    sctx.scale(SPRITE_DPR, SPRITE_DPR);

    // 1. 外层大气瑞利散射辉光
    if (!isPurePrint) {
      const atmoR = r * atmoMult;
      const atmoGrad = sctx.createRadialGradient(
        pad - r * 0.18,
        pad - r * 0.18,
        r * 0.72,
        pad,
        pad,
        atmoR,
      );
      atmoGrad.addColorStop(0, formatShadedRgb(style.rgb, 0.35, isFocus ? 0.34 : 0.2));
      atmoGrad.addColorStop(0.55, formatShadedRgb(style.rgb, 0.15, isFocus ? 0.14 : 0.07));
      atmoGrad.addColorStop(1, formatShadedRgb(style.rgb, 0, 0));
      sctx.beginPath();
      sctx.arc(pad, pad, atmoR, 0, Math.PI * 2);
      sctx.fillStyle = atmoGrad;
      sctx.fill();
    }

    // 2. 一次性球内圆形裁剪：漫反射球体 + 基础表面肌理 + 新月阴影 + 菲涅尔边缘亮弧
    sctx.save();
    sctx.beginPath();
    sctx.arc(pad, pad, r, 0, Math.PI * 2);
    sctx.clip();

    const bodyGrad = sctx.createRadialGradient(
      pad - r * 0.38,
      pad - r * 0.38,
      r * 0.08,
      pad + r * 0.15,
      pad + r * 0.15,
      r * 1.25,
    );
    bodyGrad.addColorStop(0, formatShadedRgb(style.rgb, 0.58, 1));
    bodyGrad.addColorStop(0.36, formatShadedRgb(style.rgb, 0.16, 1));
    bodyGrad.addColorStop(0.76, formatShadedRgb(style.rgb, -0.22, 1));
    bodyGrad.addColorStop(1, formatShadedRgb(style.rgb, -0.52, 1));
    sctx.fillStyle = bodyGrad;
    sctx.fillRect(pad - r, pad - r, r * 2, r * 2);

    sctx.save();
    sctx.translate(pad, pad);
    sctx.rotate(-0.2);
    if (archetype === 'gas-giant') {
      const bands = [-0.52, -0.22, 0.08, 0.38, 0.64];
      bands.forEach((by, bIdx) => {
        const bandH = r * (bIdx % 2 === 0 ? 0.18 : 0.11);
        sctx.fillStyle =
          bIdx % 2 === 0
            ? formatShadedRgb(style.rgb, 0.38, 0.24)
            : formatShadedRgb(style.rgb, -0.35, 0.2);
        sctx.fillRect(-r * 1.2, by * r - bandH / 2, r * 2.4, bandH);
      });
    } else if (archetype === 'terrestrial') {
      sctx.fillStyle = 'rgba(255, 255, 255, 0.2)';
      sctx.beginPath();
      sctx.ellipse(-r * 0.16, -r * 0.24, r * 0.52, r * 0.15, 0.12, 0, Math.PI * 2);
      sctx.fill();
      sctx.beginPath();
      sctx.ellipse(r * 0.2, r * 0.26, r * 0.44, r * 0.13, -0.1, 0, Math.PI * 2);
      sctx.fill();
    } else if (archetype === 'crystal') {
      sctx.strokeStyle = 'rgba(255, 255, 255, 0.34)';
      sctx.lineWidth = 0.95;
      sctx.beginPath();
      sctx.ellipse(0, 0, r * 0.54, r * 0.95, 0, 0, Math.PI * 2);
      sctx.stroke();
      sctx.beginPath();
      sctx.ellipse(0, 0, r * 0.95, r * 0.44, 0, 0, Math.PI * 2);
      sctx.stroke();
    } else {
      sctx.fillStyle = formatShadedRgb(style.rgb, -0.35, 0.22);
      sctx.beginPath();
      sctx.arc(-r * 0.18, -r * 0.15, r * 0.22, 0, Math.PI * 2);
      sctx.fill();
      sctx.beginPath();
      sctx.arc(r * 0.24, r * 0.26, r * 0.15, 0, Math.PI * 2);
      sctx.fill();
    }

    if (hasRing) {
      sctx.fillStyle = formatShadedRgb(shadowRgb, 0, 0.22);
      sctx.fillRect(-r * 1.2, r * 0.06, r * 2.4, r * 0.09);
    }
    sctx.restore();

    const shadowGrad = sctx.createRadialGradient(
      pad - r * 0.45,
      pad - r * 0.45,
      r * 0.45,
      pad - r * 0.12,
      pad - r * 0.12,
      r * 1.38,
    );
    shadowGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
    shadowGrad.addColorStop(0.58, 'rgba(0, 0, 0, 0.06)');
    shadowGrad.addColorStop(0.84, formatShadedRgb(shadowRgb, 0, 0.52));
    shadowGrad.addColorStop(1, formatShadedRgb(shadowRgb, 0, 0.76));
    sctx.fillStyle = shadowGrad;
    sctx.fillRect(pad - r, pad - r, r * 2, r * 2);

    sctx.beginPath();
    sctx.arc(pad, pad, Math.max(1, r - 0.5), Math.PI * 0.82, Math.PI * 1.68);
    sctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
    sctx.lineWidth = Math.max(1.1, r * 0.085);
    sctx.lineCap = 'round';
    sctx.stroke();

    sctx.restore();
  }

  const created: PlanetBodySprite = { canvas: c, pad, qRadius };
  cache.set(spriteKey, created);
  return created;
}

/** 绘制倾斜双层行星环的远端/近端半弧（实现真三维球环前后包裹遮挡） */
function drawPlanetaryRingHalf(
  ctx: CanvasRenderingContext2D,
  node: PlanetLayoutNode,
  r: number,
  style: PrecomputedColorStyle,
  clockSeconds: number,
  isFront: boolean,
  isHighlighted: boolean,
  animateOrb: boolean,
) {
  const rx = r * 1.75;
  const ry = r * 0.48;
  const startAngle = isFront ? 0 : Math.PI;
  const endAngle = isFront ? Math.PI : Math.PI * 2;

  ctx.save();
  ctx.translate(node.x, node.y);
  ctx.rotate(node.ringTilt);

  let mainStroke = style.ringBack;
  if (isFront && isHighlighted) {
    mainStroke = style.ringFrontHi;
  } else if (isFront) {
    mainStroke = style.ringFront;
  }
  ctx.beginPath();
  ctx.ellipse(0, 0, rx, ry, 0, startAngle, endAngle);
  ctx.strokeStyle = mainStroke;
  ctx.lineWidth = Math.max(1.5, r * 0.16);
  ctx.stroke();

  ctx.beginPath();
  ctx.ellipse(0, 0, rx * 1.15, ry * 1.15, 0, startAngle, endAngle);
  ctx.strokeStyle = isFront ? style.ringOuterFront : style.ringOuterBack;
  ctx.lineWidth = Math.max(0.75, r * 0.055);
  ctx.stroke();

  if (animateOrb) {
    const orbAngle = (clockSeconds * 0.65 + node.seed * 2.1) % (Math.PI * 2);
    const inThisHalf = isFront ? orbAngle >= 0 && orbAngle < Math.PI : orbAngle >= Math.PI;
    if (inThisHalf) {
      ctx.beginPath();
      ctx.arc(
        Math.cos(orbAngle) * rx,
        Math.sin(orbAngle) * ry,
        Math.max(1.4, r * 0.09),
        0,
        Math.PI * 2,
      );
      ctx.fillStyle = style.ringOrb;
      ctx.fill();
    }
  }
  ctx.restore();
}

/** 使用离屏高清贴图 + 屏幕像素分级细节（LOD）绘制立体星球（零实时 ctx.clip 与零渐变重复分配） */
function drawPlanetWithLod(params: {
  ctx: CanvasRenderingContext2D;
  node: PlanetLayoutNode;
  style: PrecomputedColorStyle;
  pal: PlanetThemePalette;
  bodyCache: Map<string, PlanetBodySprite>;
  moonCache: Map<string, HTMLCanvasElement>;
  camScale: number;
  visualScale: number;
  ambientMotion: boolean;
  clockSeconds: number;
  isFocus: boolean;
  isOutNei: boolean;
  isInNei: boolean;
  dimmed: boolean;
  isOpenedTab: boolean;
}) {
  const {
    ctx,
    node,
    style,
    pal,
    bodyCache,
    moonCache,
    camScale,
    visualScale,
    ambientMotion,
    clockSeconds,
    isFocus,
    isOutNei,
    isInNei,
    dimmed,
    isOpenedTab,
  } = params;

  const r = node.radius * node.hoverScale * visualScale;
  const screenR = r * camScale;
  const isHighlighted = isFocus || isOutNei || isInNei;
  // 屏幕实际像素半径 >= 11px 或处于悬停一阶关系网时才开启伴星公转与球面自转微云斑
  const showFineDetail = !dimmed && (isHighlighted || screenR >= 11);

  ctx.save();
  if (dimmed) {
    ctx.globalAlpha = 0.15;
  }

  if (node.hasRing) {
    drawPlanetaryRingHalf(
      ctx,
      node,
      r,
      style,
      clockSeconds,
      false,
      isHighlighted,
      showFineDetail && ambientMotion,
    );
  }

  let moonPos: { x: number; y: number; inFront: boolean; r: number } | null = null;
  let moonSprite: HTMLCanvasElement | null = null;
  if (node.hasMoon && showFineDetail) {
    const mAngle = (clockSeconds * node.moonSpeed + node.moonPhase) % (Math.PI * 2);
    const orbitRx = r * 1.68;
    const orbitRy = r * 0.68;
    const tilt = node.ringTilt * 0.8;
    const lx = Math.cos(mAngle) * orbitRx;
    const ly = Math.sin(mAngle) * orbitRy;
    moonPos = {
      x: node.x + lx * Math.cos(tilt) - ly * Math.sin(tilt),
      y: node.y + lx * Math.sin(tilt) + ly * Math.cos(tilt),
      inFront: Math.sin(mAngle) >= 0,
      r: Math.max(2.1, r * 0.17),
    };
    moonSprite = getOrCreateMoonSprite(moonCache, style, pal.shadowRgb);

    ctx.save();
    ctx.translate(node.x, node.y);
    ctx.rotate(tilt);
    ctx.beginPath();
    ctx.ellipse(0, 0, orbitRx, orbitRy, 0, 0, Math.PI * 2);
    ctx.strokeStyle = style.moonOrbit;
    ctx.lineWidth = 0.75;
    ctx.stroke();
    ctx.restore();

    if (!moonPos.inFront) {
      const mSpan = moonPos.r * (16 / 6);
      ctx.drawImage(moonSprite, moonPos.x - mSpan / 2, moonPos.y - mSpan / 2, mSpan, mSpan);
    }
  }

  // 直接贴入预烘焙的高清立体球体贴图（按基准量化半径复用，支持平滑 hoverScale 缩放）
  const qRadius = Math.max(4, Math.round(node.radius * 2) / 2);
  const bodySprite = getOrCreatePlanetBodySprite({
    cache: bodyCache,
    archetype: node.planetArchetype,
    hasRing: node.hasRing,
    qRadius,
    style,
    shadowRgb: pal.shadowRgb,
    isPurePrint: pal.isPurePrint,
    isFocus,
  });
  const drawHalf = bodySprite.pad * (r / bodySprite.qRadius);
  ctx.drawImage(
    bodySprite.canvas,
    node.x - drawHalf,
    node.y - drawHalf,
    drawHalf * 2,
    drawHalf * 2,
  );

  // 近景与大枢纽星叠加真球面正弦投影自转风暴斑/云团（严格落在球面内，无需 ctx.clip）
  if (showFineDetail && ambientMotion && !pal.isPurePrint && !node.isPdf) {
    const spinPhase = clockSeconds * (node.spinSpeed * 0.085) + node.seed * 0.7;
    const facing = Math.cos(spinPhase);
    if (facing > -0.1) {
      const visAlpha = Math.min(1, (facing + 0.1) / 0.85) * 0.28;
      const lonX = Math.sin(spinPhase) * r * 0.48;
      const foreshorten = Math.max(0.32, facing * 0.78 + 0.22);
      ctx.save();
      ctx.translate(node.x, node.y);
      ctx.rotate(node.ringTilt * 0.55);
      ctx.beginPath();
      ctx.ellipse(lonX, r * 0.12, r * 0.26 * foreshorten, r * 0.11, 0, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255, 255, 255, ${visAlpha.toFixed(3)})`;
      ctx.fill();
      ctx.restore();
    }
  }

  if (isHighlighted) {
    let hiCol = pal.accent;
    if (isInNei && !isOutNei && !isFocus) {
      hiCol = pal.sky;
    }
    ctx.beginPath();
    ctx.arc(node.x, node.y, r + 2.2, 0, Math.PI * 2);
    ctx.strokeStyle = hiCol;
    ctx.lineWidth = isFocus ? 1.8 : 1.35;
    ctx.stroke();
  }

  if (node.hasRing) {
    drawPlanetaryRingHalf(
      ctx,
      node,
      r,
      style,
      clockSeconds,
      true,
      isHighlighted,
      showFineDetail && ambientMotion,
    );
  }
  if (moonPos && moonPos.inFront && moonSprite) {
    const mSpan = moonPos.r * (16 / 6);
    ctx.drawImage(moonSprite, moonPos.x - mSpan / 2, moonPos.y - mSpan / 2, mSpan, mSpan);
  }

  if (isOpenedTab && (isHighlighted || screenR >= 5)) {
    const bx = node.x + r * 0.74;
    const by = node.y - r * 0.74;
    ctx.beginPath();
    ctx.arc(bx, by, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = pal.accent;
    ctx.strokeStyle = pal.cardBg;
    ctx.lineWidth = 1.3;
    ctx.fill();
    ctx.stroke();
  }

  ctx.restore();
}

export interface KnowledgePlanetViewProps {
  graph: KnowledgeGraphPayload | null;
  loading: boolean;
  error: string | null;
  docRoots: DocRootInfo[];
  openTabs: string[];
  lang: 'zh' | 'en';
  memoryRef: MutableRefObject<PlanetViewMemory>;
  onOpenDoc: (virtualPath: string) => void;
  onCreateDoc: () => void;
  onOpenFolder?: () => void;
  /** 专注模式收起左侧目录栏时，在左上悬浮胶囊内提供展开目录栏入口 */
  onExpandSidebar?: () => void;
  onRetry: () => void;
}

/**
 * 知识星球全幅沉浸式三维天体文档引用图谱：
 * - 同一世界多星系呼吸星云分簇展示自有工作区与全部在线外部根（互不串线）；
 * - 采用离屏高清立体球体贴图缓存 + 1x DPR 静态星云星盘底图 + 屏幕像素 LOD 分级，百/千级星球满帧流畅；
 * - 切离 `.planet` 页签或窗口隐藏时立即停帧，日常写作阅读 0% 处理器空转。
 */
export function KnowledgePlanetView({
  graph,
  loading,
  error,
  docRoots,
  openTabs,
  lang,
  memoryRef,
  onOpenDoc,
  onCreateDoc,
  onOpenFolder,
  onExpandSidebar,
  onRetry,
}: KnowledgePlanetViewProps) {
  const zh = lang !== 'en';
  const t = getDict(lang);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hoverCardRef = useRef<HTMLDivElement | null>(null);

  const [hideOrphans, setHideOrphans] = useState<boolean>(memoryRef.current.hideOrphans);
  const [ambientMotion, setAmbientMotion] = useState<boolean>(() => {
    if (memoryRef.current.ambientMotion !== null) {
      return memoryRef.current.ambientMotion;
    }
    return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [zoomPercent, setZoomPercent] = useState(() =>
    Math.round((memoryRef.current.camera?.scale ?? 0.88) * 100),
  );
  const [hoveredInfo, setHoveredInfo] = useState<{
    node: PlanetLayoutNode;
    galaxyName: string;
    galaxyColor: string;
    isSelected: boolean;
  } | null>(null);
  const [themeRevision, setThemeRevision] = useState(0);

  const rootDisplayNames = useMemo(() => buildRootDisplayNameMap(docRoots), [docRoots]);

  const galaxies = useMemo(() => {
    if (!graph) return [];
    return graph.galaxies.map((g) => {
      if (g.kind === 'workspace' || g.id === 'workspace') {
        return { ...g, name: t.kbWorkspaceRootLabel };
      }
      const resolvedName = g.rootId ? (rootDisplayNames[g.rootId] ?? g.name) : g.name;
      return { ...g, name: resolvedName };
    });
  }, [graph, rootDisplayNames, t.kbWorkspaceRootLabel]);

  const galaxyAnchors = useMemo<PlanetGalaxyAnchor[]>(
    () => computeGalaxyAnchors(galaxies),
    [galaxies],
  );
  const galaxyAnchorMap = useMemo(
    () => new Map(galaxyAnchors.map((a) => [a.id, a])),
    [galaxyAnchors],
  );

  // 维护动画循环内直接读写的 ref 与离屏缓存，杜绝每帧触发 React 重渲染或重复光栅化
  const nodesRef = useRef<PlanetLayoutNode[]>([]);
  const visibleNodesRef = useRef<PlanetLayoutNode[]>([]);
  const sortedVisibleNodesRef = useRef<PlanetLayoutNode[]>([]);
  const nodeMapRef = useRef<Map<string, PlanetLayoutNode>>(new Map());
  const edgesRef = useRef(graph?.edges ?? []);
  const anchorsRef = useRef<PlanetGalaxyAnchor[]>(galaxyAnchors);
  const anchorMapRef = useRef<Map<string, PlanetGalaxyAnchor>>(galaxyAnchorMap);
  const openTabsSetRef = useRef<Set<string>>(new Set(openTabs));
  const hideOrphansRef = useRef(hideOrphans);
  const ambientMotionRef = useRef(ambientMotion);
  const paletteRef = useRef(readPlanetThemePalette());
  const bodySpriteCacheRef = useRef<{ paletteKey: string; map: Map<string, PlanetBodySprite> }>({
    paletteKey: '',
    map: new Map(),
  });
  const moonSpriteCacheRef = useRef<{ paletteKey: string; map: Map<string, HTMLCanvasElement> }>({
    paletteKey: '',
    map: new Map(),
  });
  const bgLayerRef = useRef<{ canvas: HTMLCanvasElement | null; key: string }>({
    canvas: null,
    key: '',
  });
  const textWidthCacheRef = useRef<Map<string, number>>(new Map());
  const layoutRevisionRef = useRef(0);
  const selectedNodeRef = useRef<PlanetLayoutNode | null>(null);
  const hoveredNodeRef = useRef<PlanetLayoutNode | null>(null);
  const lastNodeClickRef = useRef<{ path: string | null; time: number }>({
    path: null,
    time: 0,
  });
  const draggedNodeRef = useRef<PlanetLayoutNode | null>(null);
  const isPanningRef = useRef(false);
  const pointerDownRef = useRef({ x: 0, y: 0 });
  const lastPointerRef = useRef({ x: 0, y: 0 });
  const movedBeyondClickRef = useRef(false);
  const cameraRef = useRef<PlanetCameraState>(
    memoryRef.current.camera ?? { x: 0, y: 0, scale: 0.88 },
  );
  const cameraTargetRef = useRef<PlanetCameraState | null>(null);
  const simAlphaRef = useRef(1);
  const clockRef = useRef(0);
  const lastFrameRef = useRef(performance.now());
  const rafIdRef = useRef(0);
  const hasFittedInitialRef = useRef(Boolean(memoryRef.current.camera));
  const scheduleFrameRef = useRef<() => void>(() => {});
  const lastZoomLabelRef = useRef(zoomPercent);
  const onOpenDocRef = useRef(onOpenDoc);
  onOpenDocRef.current = onOpenDoc;

  useEffect(() => {
    openTabsSetRef.current = new Set(openTabs);
  }, [openTabs]);

  useEffect(() => {
    anchorsRef.current = galaxyAnchors;
    anchorMapRef.current = galaxyAnchorMap;
  }, [galaxyAnchors, galaxyAnchorMap]);

  useEffect(() => {
    hideOrphansRef.current = hideOrphans;
    memoryRef.current.hideOrphans = hideOrphans;
  }, [hideOrphans, memoryRef]);

  useEffect(() => {
    ambientMotionRef.current = ambientMotion;
    memoryRef.current.ambientMotion = ambientMotion;
  }, [ambientMotion, memoryRef]);

  // 监听文档根节点主题 / 诗境 / 强调色变更，实时同步预解析色板并使离屏贴图缓存自动更新
  useEffect(() => {
    paletteRef.current = readPlanetThemePalette();
    const observer = new MutationObserver(() => {
      paletteRef.current = readPlanetThemePalette();
      setThemeRevision((v) => v + 1);
      scheduleFrameRef.current();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-skin', 'data-accent'],
    });
    return () => observer.disconnect();
  }, []);

  /** 判断某颗星球在当前过滤开关下是否可见 */
  const isNodeVisible = useCallback((node: PlanetLayoutNode) => {
    if (!hideOrphansRef.current) return true;
    return node.inNeighbors.size > 0 || node.outNeighbors.size > 0;
  }, []);

  /** 仅在图谱变更或孤星过滤翻转时重算一次可见节点与按半径降序数组（消除每帧与鼠标移动的重复 filter/sort） */
  const syncVisibleNodesCache = useCallback(() => {
    const filtered = hideOrphansRef.current
      ? nodesRef.current.filter((n) => n.inNeighbors.size > 0 || n.outNeighbors.size > 0)
      : nodesRef.current;
    visibleNodesRef.current = filtered;
    sortedVisibleNodesRef.current = [...filtered].sort((a, b) => b.radius - a.radius);
  }, []);

  /** 节流更新右下角缩放百分比显示 */
  const syncZoomReadout = useCallback((scale: number) => {
    const pct = Math.round(scale * 100);
    if (pct !== lastZoomLabelRef.current) {
      lastZoomLabelRef.current = pct;
      setZoomPercent(pct);
    }
  }, []);

  /** 实时定位悬停提示卡（置于星球斜上方以避开正下方标题胶囊，避免遮挡关系航线与文字） */
  const positionHoverCard = useCallback((node: PlanetLayoutNode | null) => {
    const card = hoverCardRef.current;
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!card || !canvas || !stage || !node || draggedNodeRef.current || isPanningRef.current) {
      return;
    }
    const rect = stage.getBoundingClientRect();
    const cam = cameraRef.current;
    const visualScale = computePlanetVisualScale(cam.scale);
    const pt = worldToScreen(node.x, node.y, rect.width, rect.height, cam);
    if (pt.x < -24 || pt.x > rect.width + 24 || pt.y < -24 || pt.y > rect.height + 24) {
      card.style.visibility = 'hidden';
      return;
    }
    card.style.visibility = 'visible';
    const cardW = card.offsetWidth || 252;
    const cardH = card.offsetHeight || 152;
    const sR = node.radius * node.hoverScale * visualScale * cam.scale;
    const offsetR = sR + (node.hasRing ? 18 : 14);
    let left = pt.x + offsetR;
    if (left + cardW > rect.width - 14) {
      left = Math.max(14, pt.x - cardW - offsetR);
    }
    // 默认停靠在星球斜上方，底边高于星球下沿标题区，绝不压住标题文字
    let top = pt.y - cardH + Math.min(8, sR * 0.35);
    if (top < 60) {
      // 靠近画布顶端时翻至下方标题区之下
      top = Math.min(Math.max(60, rect.height - cardH - 54), pt.y + sR + 34);
    } else if (top + cardH > rect.height - 54) {
      top = Math.max(60, rect.height - cardH - 54);
    }
    card.style.left = `${Math.round(left)}px`;
    card.style.top = `${Math.round(top)}px`;
  }, []);

  /** 同步提示卡展示内容（仅当鼠标实际移入某颗星球时才显示，移开即收起不挡视线） */
  const syncInspectorCard = useCallback(() => {
    const hoverTarget = hoveredNodeRef.current;
    if (!hoverTarget) {
      setHoveredInfo(null);
      return;
    }
    const isSelected = selectedNodeRef.current?.path === hoverTarget.path;
    const anchor = anchorMapRef.current.get(hoverTarget.galaxyId);
    const pal = paletteRef.current;
    const gColor = pal.galaxyColors[(anchor?.colorIndex ?? 0) % pal.galaxyColors.length];
    setHoveredInfo({
      node: hoverTarget,
      galaxyName: anchor?.name ?? t.kbWorkspaceRootLabel,
      galaxyColor: gColor,
      isSelected,
    });
    requestAnimationFrame(() => positionHoverCard(hoverTarget));
  }, [positionHoverCard, t.kbWorkspaceRootLabel]);

  /** 设置或取消单击锁定选中的星球 */
  const setSelectedPlanet = useCallback(
    (node: PlanetLayoutNode | null) => {
      selectedNodeRef.current = node;
      memoryRef.current.selectedPath = node ? node.path : null;
      syncInspectorCard();
    },
    [memoryRef, syncInspectorCard],
  );

  /** 更新当前指针悬停星球状态（移入星球浮现提示卡，移出即隐藏提示卡并保留选中拓扑） */
  const setHoveredPlanet = useCallback(
    (node: PlanetLayoutNode | null) => {
      if (hoveredNodeRef.current === node) {
        if (node) positionHoverCard(node);
        return;
      }
      hoveredNodeRef.current = node;
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.style.cursor = node ? 'pointer' : 'grab';
      }
      syncInspectorCard();
    },
    [positionHoverCard, syncInspectorCard],
  );

  /** 主渲染函数：1x DPR 离屏星盘星云底图 + 3 批合并星尘 + 分批航线 + 离屏贴图立体星球 + 缓存宽度标题 */
  const renderCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const visibleNodes = visibleNodesRef.current;
    const rawDpr = window.devicePixelRatio || 1;
    const isActivelyMoving =
      ambientMotionRef.current ||
      simAlphaRef.current > 0.003 ||
      Boolean(cameraTargetRef.current) ||
      Boolean(draggedNodeRef.current) ||
      isPanningRef.current;
    // 大规模星图在连续运动帧限制为 1.5x DPR 降低 44% 像素吞吐，静止帧或中小星图保持 2x 高清
    const maxDpr = visibleNodes.length > 180 && isActivelyMoving ? 1.5 : 2;
    const dpr = Math.min(rawDpr, maxDpr);
    const targetW = Math.round(rect.width * dpr);
    const targetH = Math.round(rect.height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const pal = paletteRef.current;
    const cam = cameraRef.current;
    const rawHovered = hoveredNodeRef.current;
    const hovered = selectedNodeRef.current ?? rawHovered;
    const clockSeconds = clockRef.current;

    if (bodySpriteCacheRef.current.paletteKey !== pal.key) {
      bodySpriteCacheRef.current = { paletteKey: pal.key, map: new Map() };
      moonSpriteCacheRef.current = { paletteKey: pal.key, map: new Map() };
    }

    // 单遍按 galaxyId 分组并基于稳定平衡锚点 (baseX, baseY) 计算各星系质心包络
    const galaxyMembersMap = new Map<string, PlanetLayoutNode[]>();
    for (const node of visibleNodes) {
      const list = galaxyMembersMap.get(node.galaxyId);
      if (list) {
        list.push(node);
      } else {
        galaxyMembersMap.set(node.galaxyId, [node]);
      }
    }
    const galaxyEnvelopes: Array<{
      anchor: PlanetGalaxyAnchor;
      style: PrecomputedColorStyle;
      count: number;
      mx: number;
      my: number;
      maxR: number;
    }> = [];
    for (const anchor of anchorsRef.current) {
      const members = galaxyMembersMap.get(anchor.id);
      if (!members || members.length === 0) continue;
      let mx = 0;
      let my = 0;
      for (const m of members) {
        mx += m.baseX;
        my += m.baseY;
      }
      mx /= members.length;
      my /= members.length;
      let maxR = 58;
      for (const m of members) {
        const d = Math.hypot(m.baseX - mx, m.baseY - my) + m.radius + 36;
        if (d > maxR) maxR = d;
      }
      const style = pal.galaxyStyles[anchor.colorIndex % pal.galaxyStyles.length];
      galaxyEnvelopes.push({
        anchor,
        style,
        count: members.length,
        mx,
        my,
        maxR,
      });
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, rect.width, rect.height);

    // 0. 视差微星尘（按 3 个闪烁批次合并路径，每帧仅 3 次 fill 调用）
    if (!pal.isPurePrint) {
      const baseAlpha = pal.isDark ? 0.14 : 0.08;
      const dustShift = pal.isDark ? 0.25 : 0;
      for (let bIdx = 0; bIdx < STARFIELD_BUCKETS.length; bIdx += 1) {
        const bucket = STARFIELD_BUCKETS[bIdx];
        const twinkle = 0.58 + 0.42 * Math.sin(clockSeconds * (0.85 + bIdx * 0.28) + bIdx * 2.1);
        ctx.beginPath();
        for (const star of bucket) {
          const px = ((star.x - cam.x * star.depth) * 0.75) % rect.width;
          const py = ((star.y - cam.y * star.depth) * 0.75) % rect.height;
          const sx = px < 0 ? px + rect.width : px;
          const sy = py < 0 ? py + rect.height : py;
          ctx.moveTo(sx + star.size, sy);
          ctx.arc(sx, sy, star.size, 0, Math.PI * 2);
        }
        ctx.fillStyle = formatShadedRgb(pal.dustRgb, dustShift, baseAlpha * twinkle);
        ctx.fill();
      }
    }

    // 1. 1x DPR 离屏缓存层：天文星盘测绘环 + 大面积星系星云晕场（静止悬浮浏览期间 0ms 直接复用）
    const wInt = Math.max(1, Math.round(rect.width));
    const hInt = Math.max(1, Math.round(rect.height));
    const bgKey = `${wInt}x${hInt}|${cam.x.toFixed(1)},${cam.y.toFixed(1)},${cam.scale.toFixed(4)}|${hovered ? 1 : 0}|${hideOrphansRef.current ? 1 : 0}|${pal.key}|${layoutRevisionRef.current}`;
    if (!bgLayerRef.current.canvas || bgLayerRef.current.key !== bgKey) {
      const bgCanvas = bgLayerRef.current.canvas ?? document.createElement('canvas');
      if (bgCanvas.width !== wInt || bgCanvas.height !== hInt) {
        bgCanvas.width = wInt;
        bgCanvas.height = hInt;
      }
      const bctx = bgCanvas.getContext('2d');
      if (bctx) {
        bctx.clearRect(0, 0, wInt, hInt);

        // 星盘 24 刻度极坐标测绘环与方位度数读数
        bctx.save();
        const dialCenter = worldToScreen(0, 0, wInt, hInt, cam);
        bctx.strokeStyle = pal.reticleStroke;
        bctx.lineWidth = 1;
        const dialRadii = [190, 385, 580];
        dialRadii.forEach((dr, idx) => {
          const sr = dr * Math.pow(cam.scale, 0.45);
          bctx.beginPath();
          bctx.setLineDash(idx === 1 ? [3, 9] : []);
          bctx.arc(dialCenter.x, dialCenter.y, sr, 0, Math.PI * 2);
          bctx.stroke();
        });
        bctx.setLineDash([]);
        bctx.beginPath();
        bctx.moveTo(0, dialCenter.y);
        bctx.lineTo(wInt, dialCenter.y);
        bctx.moveTo(dialCenter.x, 0);
        bctx.lineTo(dialCenter.x, hInt);
        bctx.stroke();

        const outerDialR = dialRadii[1] * Math.pow(cam.scale, 0.45);
        for (let i = 0; i < 24; i += 1) {
          const ang = (i / 24) * Math.PI * 2;
          const tickHalf = i % 6 === 0 ? 6 : 3;
          bctx.beginPath();
          bctx.moveTo(
            dialCenter.x + Math.cos(ang) * (outerDialR - tickHalf),
            dialCenter.y + Math.sin(ang) * (outerDialR - tickHalf),
          );
          bctx.lineTo(
            dialCenter.x + Math.cos(ang) * (outerDialR + tickHalf),
            dialCenter.y + Math.sin(ang) * (outerDialR + tickHalf),
          );
          bctx.stroke();
        }
        bctx.fillStyle = pal.text4;
        bctx.globalAlpha = 0.42;
        bctx.font = '600 10px "DIN Alternate", "Bahnschrift", sans-serif';
        bctx.textAlign = 'center';
        bctx.fillText('000° N', dialCenter.x + 24, Math.max(66, dialCenter.y - outerDialR - 8));
        bctx.fillText('090° E', Math.min(wInt - 36, dialCenter.x + outerDialR + 26), dialCenter.y - 6);
        bctx.fillText('180° S', dialCenter.x + 24, Math.min(hInt - 54, dialCenter.y + outerDialR + 16));
        bctx.restore();

        // 各星系大面积星云径向晕场（1x DPR 柔和渐变，节省 75% 填充像素）
        if (!pal.isPurePrint) {
          bctx.save();
          bctx.translate(wInt / 2, hInt / 2);
          bctx.scale(cam.scale, cam.scale);
          bctx.translate(-cam.x, -cam.y);
          for (const env of galaxyEnvelopes) {
            const nebR = env.maxR * 1.24;
            const grad = bctx.createRadialGradient(env.mx, env.my, 6, env.mx, env.my, nebR);
            grad.addColorStop(0, hovered ? env.style.nebulaHoverInner : env.style.nebulaInner);
            grad.addColorStop(0.62, hovered ? env.style.nebulaHoverMid : env.style.nebulaMid);
            grad.addColorStop(1, env.style.nebulaZero);
            bctx.fillStyle = grad;
            bctx.beginPath();
            bctx.arc(env.mx, env.my, nebR, 0, Math.PI * 2);
            bctx.fill();
          }
          bctx.restore();
        }
      }
      bgLayerRef.current = { canvas: bgCanvas, key: bgKey };
    }
    if (bgLayerRef.current.canvas) {
      ctx.drawImage(bgLayerRef.current.canvas, 0, 0, rect.width, rect.height);
    }

    const visualScale = computePlanetVisualScale(cam.scale);

    // 进入世界相机空间绘制几何星系冠冕、航线与立体星球本体
    ctx.save();
    ctx.translate(rect.width / 2, rect.height / 2);
    ctx.scale(cam.scale, cam.scale);
    ctx.translate(-cam.x, -cam.y);

    // 视口裁剪包围盒（跳过屏幕外节点与航线）
    const viewMinX = cam.x - rect.width / 2 / cam.scale - 90;
    const viewMaxX = cam.x + rect.width / 2 / cam.scale + 90;
    const viewMinY = cam.y - rect.height / 2 / cam.scale - 90;
    const viewMaxY = cam.y + rect.height / 2 / cam.scale + 90;

    // 2. 各星系顶部 56° 弧形冠冕与高清星系铭牌（保留在主画布高分屏绘制确保文字锐利）
    for (const env of galaxyEnvelopes) {
      ctx.save();
      const arcR = env.maxR + 8;
      ctx.beginPath();
      ctx.arc(env.mx, env.my, arcR, -Math.PI / 2 - 0.44, -Math.PI / 2 + 0.44);
      ctx.strokeStyle = hovered ? env.style.crownHoverStroke : env.style.crownStroke;
      ctx.lineWidth = 1 / Math.pow(cam.scale, 0.4);
      ctx.stroke();

      let titleAlpha = 0.78;
      if (cam.scale > 1.55) {
        titleAlpha = 0.28;
      }
      if (hovered) {
        titleAlpha *= 0.45;
      }
      ctx.globalAlpha = titleAlpha;
      ctx.fillStyle = pal.text3;
      const fontSize = Math.max(10.5, 11.8 / Math.pow(cam.scale, 0.35));
      ctx.font = `600 ${fontSize.toFixed(1)}px -apple-system, "PingFang SC", sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(`${env.anchor.name} · ${env.count}`, env.mx, env.my - arcR - 8);
      ctx.restore();
    }

    // 3. 微曲贝塞尔引力航线（常态按星系分小批同色绘制 + 限量流光粒子；悬停焦点全开双色燕尾微箭头）
    const nodeMap = nodeMapRef.current;
    const allEdges = edgesRef.current;
    if (!hovered) {
      const normalLineW = 1.2 / Math.pow(cam.scale, 0.25);
      const edgesByStyle = new Map<
        number,
        Array<{ s: PlanetLayoutNode; dst: PlanetLayoutNode; cx: number; cy: number; idx: number }>
      >();
      let visibleEdgeCount = 0;

      for (let i = 0; i < allEdges.length; i += 1) {
        const edge = allEdges[i];
        const s = nodeMap.get(edge.source);
        const dst = nodeMap.get(edge.target);
        if (!s || !dst || !isNodeVisible(s) || !isNodeVisible(dst)) continue;
        if (
          (s.x < viewMinX && dst.x < viewMinX) ||
          (s.x > viewMaxX && dst.x > viewMaxX) ||
          (s.y < viewMinY && dst.y < viewMinY) ||
          (s.y > viewMaxY && dst.y > viewMaxY)
        ) {
          continue;
        }
        const isMutual = s.inNeighbors.has(dst.path);
        const ctrl = computeArcControlPoint(s.x, s.y, dst.x, dst.y, isMutual);
        const anchor = anchorMapRef.current.get(s.galaxyId);
        const styleIdx = (anchor?.colorIndex ?? 0) % pal.galaxyStyles.length;
        const bucket = edgesByStyle.get(styleIdx);
        const item = { s, dst, cx: ctrl.cx, cy: ctrl.cy, idx: i };
        if (bucket) {
          bucket.push(item);
        } else {
          edgesByStyle.set(styleIdx, [item]);
        }
        visibleEdgeCount += 1;
      }

      const edgeStride = Math.max(1, Math.ceil(visibleEdgeCount / MAX_IDLE_RENDERED_EDGES));
      const useFastStraightLine = visibleEdgeCount > 750 && cam.scale < 0.9;
      const particleStride = Math.max(1, Math.ceil(visibleEdgeCount / MAX_IDLE_PARTICLES));
      let globalSeen = 0;
      let strokeSeen = 0;

      for (const [styleIdx, list] of edgesByStyle.entries()) {
        const gStyle = pal.galaxyStyles[styleIdx];
        ctx.strokeStyle = gStyle.edgeStroke;
        ctx.lineWidth = normalLineW;

        let batchDrawn = 0;
        ctx.beginPath();
        for (let j = 0; j < list.length; j += 1) {
          const takeEdge = strokeSeen % edgeStride === 0;
          strokeSeen += 1;
          if (!takeEdge) continue;
          const item = list[j];
          ctx.moveTo(item.s.x, item.s.y);
          if (useFastStraightLine) {
            ctx.lineTo(item.dst.x, item.dst.y);
          } else {
            ctx.quadraticCurveTo(item.cx, item.cy, item.dst.x, item.dst.y);
          }
          batchDrawn += 1;
          if (batchDrawn >= EDGE_BATCH_SIZE) {
            ctx.stroke();
            ctx.beginPath();
            batchDrawn = 0;
          }
        }
        if (batchDrawn > 0) {
          ctx.stroke();
        }

        if (ambientMotionRef.current && !pal.isPurePrint) {
          ctx.beginPath();
          let hasParticle = false;
          for (let j = 0; j < list.length; j += 1) {
            const shouldSample = globalSeen % particleStride === 0;
            globalSeen += 1;
            if (!shouldSample) continue;
            const item = list[j];
            const pulseOffset = (item.idx * 0.37) % 1;
            const u = (clockSeconds * 0.16 + pulseOffset) % 1;
            const pt = sampleQuadraticBezier(
              item.s.x,
              item.s.y,
              item.cx,
              item.cy,
              item.dst.x,
              item.dst.y,
              u,
            );
            ctx.moveTo(pt.x + 1.45, pt.y);
            ctx.arc(pt.x, pt.y, 1.45, 0, Math.PI * 2);
            hasParticle = true;
          }
          if (hasParticle) {
            ctx.fillStyle = gStyle.particleFill;
            ctx.fill();
          }
        }
      }
    } else {
      // 悬停态：无关背景航线分小批退暗绘制，一阶关联出/入链高亮配燕尾微箭头与能量粒子
      const activeItems: Array<{
        s: PlanetLayoutNode;
        dst: PlanetLayoutNode;
        cx: number;
        cy: number;
        isOut: boolean;
        idx: number;
      }> = [];
      ctx.strokeStyle = pal.dimEdgeStroke;
      ctx.lineWidth = 0.85 / cam.scale;
      let bgBatchCount = 0;
      ctx.beginPath();

      const bgStride = Math.max(1, Math.ceil(allEdges.length / MAX_IDLE_RENDERED_EDGES));
      const useFastBgLine = allEdges.length > 750 && cam.scale < 0.9;
      let bgSeen = 0;

      for (let i = 0; i < allEdges.length; i += 1) {
        const edge = allEdges[i];
        const s = nodeMap.get(edge.source);
        const dst = nodeMap.get(edge.target);
        if (!s || !dst || !isNodeVisible(s) || !isNodeVisible(dst)) continue;
        if (
          (s.x < viewMinX && dst.x < viewMinX) ||
          (s.x > viewMaxX && dst.x > viewMaxX) ||
          (s.y < viewMinY && dst.y < viewMinY) ||
          (s.y > viewMaxY && dst.y > viewMaxY)
        ) {
          continue;
        }
        const isOut = s === hovered;
        const isIn = dst === hovered;
        if (isOut || isIn) {
          const isMutual = s.inNeighbors.has(dst.path);
          const ctrl = computeArcControlPoint(s.x, s.y, dst.x, dst.y, isMutual);
          activeItems.push({ s, dst, cx: ctrl.cx, cy: ctrl.cy, isOut, idx: i });
        } else {
          const takeBg = bgSeen % bgStride === 0;
          bgSeen += 1;
          if (!takeBg) continue;
          ctx.moveTo(s.x, s.y);
          if (useFastBgLine) {
            ctx.lineTo(dst.x, dst.y);
          } else {
            const isMutual = s.inNeighbors.has(dst.path);
            const ctrl = computeArcControlPoint(s.x, s.y, dst.x, dst.y, isMutual);
            ctx.quadraticCurveTo(ctrl.cx, ctrl.cy, dst.x, dst.y);
          }
          bgBatchCount += 1;
          if (bgBatchCount >= 64) {
            ctx.stroke();
            ctx.beginPath();
            bgBatchCount = 0;
          }
        }
      }
      if (bgBatchCount > 0) {
        ctx.stroke();
      }

      const hiLineW = 1.95 / Math.pow(cam.scale, 0.25);
      const hiDotR = 2.5 / Math.pow(cam.scale, 0.2);
      for (const item of activeItems) {
        const activeCol = item.isOut ? pal.accent : pal.sky;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(item.s.x, item.s.y);
        ctx.quadraticCurveTo(item.cx, item.cy, item.dst.x, item.dst.y);
        ctx.strokeStyle = activeCol;
        ctx.globalAlpha = 0.94;
        ctx.lineWidth = hiLineW;
        ctx.stroke();
        drawSwallowtailArrow(
          ctx,
          item.s.x,
          item.s.y,
          item.cx,
          item.cy,
          item.dst.x,
          item.dst.y,
          item.dst.radius * item.dst.hoverScale * visualScale,
          activeCol,
        );
        if (ambientMotionRef.current) {
          const pulseOffset = (item.idx * 0.37) % 1;
          const fastU = (clockSeconds * 0.52 + pulseOffset) % 1;
          const pt = sampleQuadraticBezier(
            item.s.x,
            item.s.y,
            item.cx,
            item.cy,
            item.dst.x,
            item.dst.y,
            fastU,
          );
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, hiDotR, 0, Math.PI * 2);
          ctx.fillStyle = activeCol;
          ctx.fill();
        }
        ctx.restore();
      }
    }

    // 4. 三维立体星球本体（跳过视口外节点；超大规模同屏自适应远景合批微球，中近景与枢纽星复用高清立体贴图）
    const openTabsSet = openTabsSetRef.current;
    const bodyCache = bodySpriteCacheRef.current.map;
    const moonCache = moonSpriteCacheRef.current.map;
    const inViewNodes: PlanetLayoutNode[] = [];
    for (let i = 0; i < visibleNodes.length; i += 1) {
      const n = visibleNodes[i];
      if (n.x >= viewMinX && n.x <= viewMaxX && n.y >= viewMinY && n.y <= viewMaxY) {
        inViewNodes.push(n);
      }
    }
    // 同屏超过 360 颗星球时提高非核心小星的批量微球阈值，消除千级半透明外大气贴图 Overdraw
    let dotRadiusThreshold = FAR_LOD_DOT_SCREEN_RADIUS;
    if (inViewNodes.length > 750) {
      dotRadiusThreshold = 8.2;
    } else if (inViewNodes.length > 360) {
      dotRadiusThreshold = 7.2;
    }
    const farDotsByStyle = new Map<number, Array<{ x: number; y: number; r: number }>>();

    for (let i = 0; i < inViewNodes.length; i += 1) {
      const node = inViewNodes[i];
      let isFocus = false;
      let isOutNei = false;
      let isInNei = false;
      if (hovered) {
        isFocus = node === hovered;
        isOutNei = hovered.outNeighbors.has(node.path);
        isInNei = hovered.inNeighbors.has(node.path);
      }
      const isPointerPeek = rawHovered === node;
      const dimmed = Boolean(hovered && !isFocus && !isOutNei && !isInNei && !isPointerPeek);
      const anchor = anchorMapRef.current.get(node.galaxyId);
      const styleIdx = (anchor?.colorIndex ?? 0) % pal.galaxyStyles.length;
      const style = pal.galaxyStyles[styleIdx];
      const worldR = node.radius * node.hoverScale * visualScale;
      const screenR = worldR * cam.scale;

      if (
        screenR < dotRadiusThreshold &&
        !node.hasRing &&
        !isFocus &&
        !isOutNei &&
        !isInNei &&
        !isPointerPeek
      ) {
        const list = farDotsByStyle.get(styleIdx);
        if (list) {
          list.push({ x: node.x, y: node.y, r: worldR });
        } else {
          farDotsByStyle.set(styleIdx, [{ x: node.x, y: node.y, r: worldR }]);
        }
        continue;
      }

      drawPlanetWithLod({
        ctx,
        node,
        style,
        pal,
        bodyCache,
        moonCache,
        camScale: cam.scale,
        visualScale,
        ambientMotion: ambientMotionRef.current,
        clockSeconds,
        isFocus,
        isOutNei,
        isInNei,
        dimmed,
        isOpenedTab: openTabsSet.has(node.path),
      });
    }

    if (farDotsByStyle.size > 0) {
      ctx.save();
      if (hovered) {
        ctx.globalAlpha = 0.15;
      }
      // 每 120 颗微球分小批填充，避免单条数千圆弧全屏复合路径引发扫描线光栅化膨胀
      const DOT_BATCH = 120;
      for (const [styleIdx, dots] of farDotsByStyle.entries()) {
        const gStyle = pal.galaxyStyles[styleIdx];
        ctx.fillStyle = gStyle.hex;
        for (let start = 0; start < dots.length; start += DOT_BATCH) {
          const end = Math.min(dots.length, start + DOT_BATCH);
          ctx.beginPath();
          for (let j = start; j < end; j += 1) {
            const d = dots[j];
            ctx.moveTo(d.x + d.r, d.y);
            ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
          }
          ctx.fill();
        }
        // 左上微高光点缀，让远景批量微星依然保有立体球感
        ctx.fillStyle = 'rgba(255, 255, 255, 0.42)';
        for (let start = 0; start < dots.length; start += DOT_BATCH) {
          const end = Math.min(dots.length, start + DOT_BATCH);
          ctx.beginPath();
          for (let j = start; j < end; j += 1) {
            const d = dots[j];
            const hr = d.r * 0.36;
            const hx = d.x - d.r * 0.3;
            const hy = d.y - d.r * 0.3;
            ctx.moveTo(hx + hr, hy);
            ctx.arc(hx, hy, hr, 0, Math.PI * 2);
          }
          ctx.fill();
        }
      }
      ctx.restore();
    }

    // 退出世界缩放变换，回到屏幕像素空间绘制锐利等高标题，彻底避免放大时字号膨胀挤占画面
    ctx.restore();

    // 5. 屏幕像素空间海图轮廓衬字 + 预排权重扫描与可读上限封顶（零每帧 sort、零压球、零叠字）
    const screenPosMap = new Map<string, { sx: number; sy: number; screenR: number }>();
    const planetDiscBoxes: Array<{ path: string; box: PlanetLabelBox }> = [];
    for (let i = 0; i < inViewNodes.length; i += 1) {
      const n = inViewNodes[i];
      const pt = worldToScreen(n.x, n.y, rect.width, rect.height, cam);
      const sR = n.radius * n.hoverScale * visualScale * cam.scale;
      const ringSpanX = n.hasRing ? sR * 1.55 : sR;
      screenPosMap.set(n.path, { sx: pt.x, sy: pt.y, screenR: sR });
      if (sR >= 2.6) {
        planetDiscBoxes.push({
          path: n.path,
          box: {
            left: pt.x - ringSpanX,
            right: pt.x + ringSpanX,
            top: pt.y - sR,
            bottom: pt.y + sR,
          },
        });
      }
    }

    // 构建免排序的优先级候选队列：主焦点 -> 指针悬停 -> 一阶关联邻居 -> 预排好序的静态半径列表
    const candidateNodes: PlanetLayoutNode[] = [];
    const seenCandidates = new Set<string>();
    const pushCandidate = (n: PlanetLayoutNode | null | undefined) => {
      if (!n || seenCandidates.has(n.path) || !screenPosMap.has(n.path)) return;
      seenCandidates.add(n.path);
      candidateNodes.push(n);
    };
    pushCandidate(hovered);
    pushCandidate(rawHovered);
    if (hovered) {
      for (const outPath of hovered.outNeighbors) {
        pushCandidate(nodeMap.get(outPath));
      }
      for (const inPath of hovered.inNeighbors) {
        pushCandidate(nodeMap.get(inPath));
      }
    } else {
      for (const n of sortedVisibleNodesRef.current) {
        if (screenPosMap.has(n.path) && !seenCandidates.has(n.path)) {
          seenCandidates.add(n.path);
          candidateNodes.push(n);
        }
      }
    }

    const widthCache = textWidthCacheRef.current;
    if (widthCache.size > MAX_TEXT_WIDTH_CACHE) {
      widthCache.clear();
    }
    const normalFont = '500 11.4px -apple-system, "PingFang SC", sans-serif';
    const boldFont = '600 12.4px -apple-system, "PingFang SC", sans-serif';

    const placedBoxes: PlanetLabelBox[] = [];
    for (const node of candidateNodes) {
      if (placedBoxes.length >= MAX_VISIBLE_LABELS && node !== hovered && node !== rawHovered) {
        break;
      }
      let isFocus = false;
      let isNeighbor = false;
      const isPointerPeek = rawHovered === node;
      if (hovered) {
        isFocus = node === hovered;
        isNeighbor = hovered.outNeighbors.has(node.path) || hovered.inNeighbors.has(node.path);
      }
      if (hovered && !isFocus && !isNeighbor && !isPointerPeek) continue;

      const showLabel =
        isFocus || isNeighbor || isPointerPeek || cam.scale >= 0.55 || node.inNeighbors.size >= 3;
      if (!showLabel) continue;

      const sp = screenPosMap.get(node.path);
      if (!sp) continue;

      const isBold = isFocus || isNeighbor;
      const fontSize = isBold ? 12.4 : 11.4;
      const fontSpec = isBold ? boldFont : normalFont;
      const displayTitle =
        !isFocus && node.title.length > 16 ? `${node.title.slice(0, 15)}…` : node.title;
      const cacheKey = `${isBold ? 1 : 0}:${displayTitle}`;
      let textW = widthCache.get(cacheKey);
      if (textW === undefined) {
        ctx.font = fontSpec;
        textW = ctx.measureText(displayTitle).width;
        widthCache.set(cacheKey, textW);
      }

      const ringPadY = node.hasRing ? Math.min(7, sp.screenR * 0.24) : 0;
      const labelY = sp.sy + sp.screenR + ringPadY + fontSize * 0.62 + 5;
      const boxH = fontSize + 6;
      const boxW = textW + 14;
      const box: PlanetLabelBox = {
        left: sp.sx - boxW / 2,
        right: sp.sx + boxW / 2,
        top: labelY - boxH / 2,
        bottom: labelY + boxH / 2,
      };
      if (!isFocus && doesLabelBoxOverlap(box, placedBoxes)) {
        continue;
      }
      // 非悬停焦点标题若会压在其他星球的球体或星环上，自动退让隐藏（放大拉开间距后自然浮现）
      if (!isFocus && !isNeighbor) {
        let hitsOtherPlanet = false;
        for (const other of planetDiscBoxes) {
          if (other.path === node.path) continue;
          const ob = other.box;
          if (
            box.left < ob.right + 3 &&
            box.right > ob.left - 3 &&
            box.top < ob.bottom + 2 &&
            box.bottom > ob.top - 2
          ) {
            hitsOtherPlanet = true;
            break;
          }
        }
        if (hitsOtherPlanet) continue;
      }
      placedBoxes.push(box);

      ctx.save();
      ctx.font = fontSpec;
      if (isFocus) {
        ctx.beginPath();
        ctx.roundRect(box.left, box.top, boxW, boxH, boxH / 2);
        ctx.fillStyle = pal.labelPill;
        ctx.fill();
        ctx.strokeStyle = pal.accent;
        ctx.lineWidth = 1;
        ctx.stroke();
      } else {
        ctx.lineJoin = 'round';
        ctx.miterLimit = 2;
        ctx.strokeStyle = pal.canvas;
        ctx.lineWidth = 3.4;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.strokeText(displayTitle, sp.sx, labelY + 0.5);
      }
      ctx.fillStyle = isBold ? pal.text1 : pal.text2;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(displayTitle, sp.sx, labelY + 0.5);
      ctx.restore();
    }

    ctx.restore();
  }, [isNodeVisible]);

  /** 按需调度动画帧；关闭律动且布局收敛静止、或页面隐藏时 100% 停帧省电 */
  const scheduleFrame = useCallback(() => {
    if (rafIdRef.current) return;
    lastFrameRef.current = performance.now();
    const tick = (now: number) => {
      rafIdRef.current = 0;
      if (document.hidden) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameRef.current) / 1000));
      lastFrameRef.current = now;
      if (ambientMotionRef.current) {
        clockRef.current += dt;
      }

      let transient = false;
      const target = cameraTargetRef.current;
      if (target) {
        const cam = cameraRef.current;
        const dx = target.x - cam.x;
        const dy = target.y - cam.y;
        const ds = target.scale - cam.scale;
        cam.x += dx * 0.16;
        cam.y += dy * 0.16;
        cam.scale += ds * 0.16;
        if (Math.abs(dx) < 0.25 && Math.abs(dy) < 0.25 && Math.abs(ds) < 0.002) {
          cam.x = target.x;
          cam.y = target.y;
          cam.scale = target.scale;
          cameraTargetRef.current = null;
        } else {
          transient = true;
        }
        syncZoomReadout(cam.scale);
      }

      const visibleNodes = visibleNodesRef.current;
      if (simAlphaRef.current > 0.0025 || draggedNodeRef.current) {
        const maxSpd = stepPlanetLayout({
          nodes: visibleNodes,
          edges: edgesRef.current,
          nodeMap: nodeMapRef.current,
          anchorMap: anchorMapRef.current,
          alpha: simAlphaRef.current,
          draggedPath: draggedNodeRef.current?.path ?? null,
        });
        layoutRevisionRef.current += 1;
        if (!draggedNodeRef.current) {
          simAlphaRef.current *= 0.94;
          if (maxSpd < 0.04) {
            simAlphaRef.current = 0;
          }
        }
        transient = true;
      }

      const stageRect = stageRef.current?.getBoundingClientRect();
      const vw = stageRect?.width || 1280;
      const vh = stageRect?.height || 800;
      const camNow = cameraRef.current;
      const driftMinX = camNow.x - vw / 2 / camNow.scale - 140;
      const driftMaxX = camNow.x + vw / 2 / camNow.scale + 140;
      const driftMinY = camNow.y - vh / 2 / camNow.scale - 140;
      const driftMaxY = camNow.y + vh / 2 / camNow.scale + 140;

      const focusNode = selectedNodeRef.current ?? hoveredNodeRef.current;
      for (const node of visibleNodes) {
        if (draggedNodeRef.current === node) {
          node.x = node.baseX;
          node.y = node.baseY;
          continue;
        }
        const inDriftView =
          node === focusNode ||
          node === hoveredNodeRef.current ||
          (node.baseX >= driftMinX &&
            node.baseX <= driftMaxX &&
            node.baseY >= driftMinY &&
            node.baseY <= driftMaxY);
        if (!inDriftView) {
          node.x = node.baseX;
          node.y = node.baseY;
          node.hoverScale = 1;
          continue;
        }

        let targetScale = 1;
        if (focusNode === node) {
          targetScale = 1.15;
        } else if (hoveredNodeRef.current === node) {
          targetScale = 1.08;
        }
        node.hoverScale += (targetScale - node.hoverScale) * 0.22;
        if (Math.abs(targetScale - node.hoverScale) > 0.004) {
          transient = true;
        }
        if (ambientMotionRef.current) {
          const isDamped = focusNode === node || hoveredNodeRef.current === node;
          const damp = isDamped ? 0.18 : 1;
          const phase = clockRef.current * node.driftFreq + node.driftPhase;
          const ox = Math.cos(phase) * node.driftAmpX * damp;
          const oy = Math.sin(phase * 1.3 + node.driftPhase) * node.driftAmpY * damp;
          node.x += (node.baseX + ox - node.x) * 0.14;
          node.y += (node.baseY + oy - node.y) * 0.14;
        } else {
          const dx = node.baseX - node.x;
          const dy = node.baseY - node.y;
          node.x += dx * 0.28;
          node.y += dy * 0.28;
          if (Math.abs(dx) > 0.05 || Math.abs(dy) > 0.05) {
            transient = true;
          }
        }
      }

      memoryRef.current.camera = { ...cameraRef.current };
      renderCanvas();
      if (hoveredNodeRef.current && !draggedNodeRef.current && !isPanningRef.current) {
        positionHoverCard(hoveredNodeRef.current);
      }
      if (ambientMotionRef.current || transient) {
        rafIdRef.current = requestAnimationFrame(tick);
      } else {
        // 刚刚停止连续运动时按高清 2x DPR 补绘一帧静止终态
        renderCanvas();
      }
    };
    rafIdRef.current = requestAnimationFrame(tick);
  }, [isNodeVisible, memoryRef, positionHoverCard, renderCanvas, syncZoomReadout]);

  scheduleFrameRef.current = scheduleFrame;

  // 增量同步最新图谱快照（配合费马黄金角螺旋均匀初值，仅需 45 步轻量预热即可瞬开收敛）
  useEffect(() => {
    if (!graph) return;
    if (memoryRef.current.layoutEpoch !== PLANET_LAYOUT_EPOCH) {
      memoryRef.current.nodes.clear();
      memoryRef.current.camera = null;
      memoryRef.current.layoutEpoch = PLANET_LAYOUT_EPOCH;
      hasFittedInitialRef.current = false;
    }
    const isInitialBuild = memoryRef.current.nodes.size === 0;
    const { nodes, nodeMap } = buildPlanetLayoutNodes(
      graph,
      galaxyAnchors,
      memoryRef.current.nodes,
    );
    nodesRef.current = nodes;
    nodeMapRef.current = nodeMap;
    edgesRef.current = graph.edges;
    memoryRef.current.nodes = nodeMap;
    syncVisibleNodesCache();
    layoutRevisionRef.current += 1;

    if (isInitialBuild && nodes.length > 0) {
      let warmupSteps = 45;
      if (nodes.length > 2200) {
        warmupSteps = 18;
      } else if (nodes.length > 900) {
        warmupSteps = 28;
      }
      let alpha = 1;
      for (let i = 0; i < warmupSteps; i += 1) {
        stepPlanetLayout({
          nodes,
          edges: graph.edges,
          nodeMap,
          anchorMap: galaxyAnchorMap,
          alpha,
          draggedPath: null,
        });
        alpha *= 0.935;
      }
      for (const n of nodes) {
        n.x = n.baseX;
        n.y = n.baseY;
      }
      simAlphaRef.current = 0.22;
    } else {
      simAlphaRef.current = Math.max(simAlphaRef.current, 0.28);
    }

    if (!hasFittedInitialRef.current && nodes.length > 0 && stageRef.current) {
      const rect = stageRef.current.getBoundingClientRect();
      const fitted = computeFitAllCamera(nodes, rect.width || 1100, rect.height || 700);
      cameraRef.current = fitted;
      memoryRef.current.camera = { ...fitted };
      syncZoomReadout(fitted.scale);
      hasFittedInitialRef.current = true;
    }

    // 同步恢复跨页签记忆的单击锁定选中星球与悬停目标，若已被删除或被孤星过滤隐藏则自动清理
    const rememberedSelectedPath = memoryRef.current.selectedPath;
    if (rememberedSelectedPath) {
      const restoredSelected = nodeMap.get(rememberedSelectedPath) ?? null;
      selectedNodeRef.current =
        restoredSelected && isNodeVisible(restoredSelected) ? restoredSelected : null;
      memoryRef.current.selectedPath = selectedNodeRef.current?.path ?? null;
    } else if (selectedNodeRef.current) {
      const refreshedSelected = nodeMap.get(selectedNodeRef.current.path) ?? null;
      selectedNodeRef.current =
        refreshedSelected && isNodeVisible(refreshedSelected) ? refreshedSelected : null;
      memoryRef.current.selectedPath = selectedNodeRef.current?.path ?? null;
    }
    if (hoveredNodeRef.current) {
      hoveredNodeRef.current = nodeMap.get(hoveredNodeRef.current.path) ?? null;
    }
    syncInspectorCard();

    scheduleFrame();
  }, [
    galaxyAnchorMap,
    galaxyAnchors,
    graph,
    isNodeVisible,
    memoryRef,
    scheduleFrame,
    syncInspectorCard,
    syncVisibleNodesCache,
    syncZoomReadout,
  ]);

  // 监听尺寸变化与浏览器可见性，卸载时彻底停止帧循环防泄漏
  useEffect(() => {
    const stage = stageRef.current;
    const ro = stage
      ? new ResizeObserver(() => {
          renderCanvas();
          if (hoveredNodeRef.current) positionHoverCard(hoveredNodeRef.current);
        })
      : null;
    if (stage && ro) {
      ro.observe(stage);
    }
    const onVis = () => {
      if (!document.hidden) {
        scheduleFrame();
      } else if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = 0;
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      ro?.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = 0;
      }
    };
  }, [positionHoverCard, renderCanvas, scheduleFrame]);

  /** 命中检测：按非线性语义缩放后的实际球体半径与屏幕热区查找指针指向的星球 */
  const hitTestNode = useCallback(
    (sx: number, sy: number): PlanetLayoutNode | null => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      const cam = cameraRef.current;
      const visualScale = computePlanetVisualScale(cam.scale);
      const world = screenToWorld(sx, sy, rect.width, rect.height, cam);
      const visible = visibleNodesRef.current;
      for (let i = visible.length - 1; i >= 0; i -= 1) {
        const n = visible[i];
        const hitR = n.radius * n.hoverScale * visualScale + 6 / cam.scale;
        if (Math.hypot(world.x - n.x, world.y - n.y) <= hitR) {
          return n;
        }
      }
      return null;
    },
    [],
  );

  // 原生非被动滚轮缩放（避免 React passive listener 警告，支持 18% ~ 500% 深度巡航）
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const cam = cameraRef.current;
      const before = screenToWorld(sx, sy, rect.width, rect.height, cam);
      const factor = Math.exp(-e.deltaY * 0.0015);
      const nextScale = Math.max(MIN_PLANET_ZOOM, Math.min(MAX_PLANET_ZOOM, cam.scale * factor));
      cam.scale = nextScale;
      cam.x = before.x - (sx - rect.width / 2) / nextScale;
      cam.y = before.y - (sy - rect.height / 2) / nextScale;
      cameraTargetRef.current = null;
      memoryRef.current.camera = { ...cam };
      syncZoomReadout(nextScale);
      if (!draggedNodeRef.current && !isPanningRef.current) {
        const hit = hitTestNode(sx, sy);
        setHoveredPlanet(hit);
        if (hit) positionHoverCard(hit);
      } else if (hoveredNodeRef.current) {
        positionHoverCard(hoveredNodeRef.current);
      }
      renderCanvas();
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [hitTestNode, memoryRef, positionHoverCard, renderCanvas, setHoveredPlanet, syncZoomReadout]);

  /** 平滑飞回包容全部可见星球的全图概览视角 */
  const handleFitAll = useCallback(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    cameraTargetRef.current = computeFitAllCamera(
      visibleNodesRef.current,
      rect.width,
      rect.height,
    );
    setHoveredPlanet(null);
    scheduleFrame();
  }, [scheduleFrame, setHoveredPlanet]);

  /** 按步进系数缩放或复位至 100% */
  const handleZoomStep = useCallback(
    (factor: number | 'reset') => {
      const cam = cameraRef.current;
      const nextScale =
        factor === 'reset'
          ? 1.0
          : Math.max(MIN_PLANET_ZOOM, Math.min(MAX_PLANET_ZOOM, cam.scale * factor));
      cameraTargetRef.current = { x: cam.x, y: cam.y, scale: nextScale };
      scheduleFrame();
    },
    [scheduleFrame],
  );

  /** 一键巡航适配聚焦至指定星系完整包络 */
  const handleJumpGalaxy = useCallback(
    (galaxyId: string) => {
      const anchor = anchorMapRef.current.get(galaxyId);
      if (!anchor) return;
      let members = visibleNodesRef.current.filter((n) => n.galaxyId === galaxyId);
      if (members.length === 0 && hideOrphansRef.current) {
        hideOrphansRef.current = false;
        setHideOrphans(false);
        syncVisibleNodesCache();
        members = visibleNodesRef.current.filter((n) => n.galaxyId === galaxyId);
      }
      const rect = stageRef.current?.getBoundingClientRect();
      if (members.length > 1 && rect && rect.width > 0 && rect.height > 0) {
        cameraTargetRef.current = computeFitAllCamera(members, rect.width, rect.height);
      } else {
        cameraTargetRef.current = {
          x: members[0]?.baseX ?? anchor.cx,
          y: members[0]?.baseY ?? anchor.cy,
          scale: 1.45,
        };
      }
      scheduleFrame();
    },
    [scheduleFrame, syncVisibleNodesCache],
  );

  /** 搜索选中某颗文档星球后平滑飞跃并高亮其一阶关系网 */
  const handleFlyToNode = useCallback(
    (path: string) => {
      const target = nodeMapRef.current.get(path);
      if (!target) return;
      if (hideOrphansRef.current && !isNodeVisible(target)) {
        hideOrphansRef.current = false;
        setHideOrphans(false);
        syncVisibleNodesCache();
      }
      cameraTargetRef.current = {
        x: target.baseX,
        y: target.baseY,
        scale: Math.max(cameraRef.current.scale, 1.85),
      };
      setSearchOpen(false);
      setSelectedPlanet(target);
      scheduleFrame();
    },
    [isNodeVisible, scheduleFrame, setSelectedPlanet, syncVisibleNodesCache],
  );

  const searchHits = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q || !graph) return [];
    return graph.nodes
      .filter(
        (n) =>
          n.title.toLowerCase().includes(q) ||
          n.folder.toLowerCase().includes(q) ||
          n.relPath.toLowerCase().includes(q),
      )
      .slice(0, 10);
  }, [graph, searchQuery]);

  const visibleStats = useMemo(() => {
    if (!graph) return { docs: 0, edges: 0, galaxies: 0 };
    if (!hideOrphans) {
      return {
        docs: graph.nodes.length,
        edges: graph.edges.length,
        galaxies: graph.galaxies.length,
      };
    }
    const connected = graph.nodes.filter((n) => n.inDegree > 0 || n.outDegree > 0);
    const activeGalaxies = new Set(connected.map((n) => n.galaxyId));
    return {
      docs: connected.length,
      edges: graph.edges.length,
      galaxies: activeGalaxies.size,
    };
  }, [graph, hideOrphans]);

  const paletteColors = useMemo(
    () => readPlanetThemePalette(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [themeRevision],
  );

  // 免除实时 backdrop-filter 画布纹理回读的高通透悬浮胶囊表面样式
  const capsuleSurfaceStyle = useMemo<CSSProperties>(() => {
    if (paletteColors.isPurePrint) {
      return {
        background: 'var(--bg-card-solid)',
        border: '1px solid var(--line)',
      };
    }
    return {
      background: 'var(--thick)',
      border: '1px solid var(--line)',
      boxShadow: 'var(--lg-shadow)',
    };
  }, [paletteColors.isPurePrint]);

  const floatPanelSurfaceStyle = useMemo<CSSProperties>(() => {
    if (paletteColors.isPurePrint) {
      return {
        background: 'var(--bg-card-solid)',
        border: '1px solid var(--line)',
      };
    }
    return {
      background: 'var(--bg-card-solid)',
      border: '1px solid var(--line)',
      boxShadow: 'var(--shadow-float)',
    };
  }, [paletteColors.isPurePrint]);

  const isUniverseEmpty = Boolean(!loading && !error && graph && graph.nodes.length === 0);
  const isFilteredEmpty = Boolean(
    !loading && !error && graph && graph.nodes.length > 0 && hideOrphans && visibleStats.docs === 0,
  );

  let stageBackground = 'var(--canvas)';
  if (!paletteColors.isPurePrint) {
    const edgeColor = paletteColors.isDark
      ? 'color-mix(in srgb, var(--canvas) 70%, #060C12 30%)'
      : 'color-mix(in srgb, var(--canvas) 90%, var(--line) 10%)';
    stageBackground = `radial-gradient(circle at 46% 48%, transparent 0%, ${edgeColor} 100%)`;
  }

  return (
    <div
      ref={stageRef}
      className="relative w-full h-full overflow-hidden select-none"
      style={{ background: stageBackground }}
      onClick={() => {
        if (searchOpen) setSearchOpen(false);
      }}
    >
      <canvas
        ref={canvasRef}
        className="block w-full h-full"
        style={{ cursor: 'grab' }}
        onPointerDown={(e) => {
          if (e.button !== 0 || !canvasRef.current) return;
          const rect = canvasRef.current.getBoundingClientRect();
          const sx = e.clientX - rect.left;
          const sy = e.clientY - rect.top;
          pointerDownRef.current = { x: sx, y: sy };
          lastPointerRef.current = { x: sx, y: sy };
          movedBeyondClickRef.current = false;
          const hit = hitTestNode(sx, sy);
          if (hit) {
            draggedNodeRef.current = hit;
          } else {
            isPanningRef.current = true;
            canvasRef.current.style.cursor = 'grabbing';
          }
          cameraTargetRef.current = null;
          canvasRef.current.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!canvasRef.current) return;
          const rect = canvasRef.current.getBoundingClientRect();
          const sx = e.clientX - rect.left;
          const sy = e.clientY - rect.top;

          if (draggedNodeRef.current || isPanningRef.current) {
            if (Math.hypot(sx - pointerDownRef.current.x, sy - pointerDownRef.current.y) >= 4) {
              movedBeyondClickRef.current = true;
            }
            const dx = sx - lastPointerRef.current.x;
            const dy = sy - lastPointerRef.current.y;
            lastPointerRef.current = { x: sx, y: sy };

            if (draggedNodeRef.current && movedBeyondClickRef.current) {
              const node = draggedNodeRef.current;
              node.baseX += dx / cameraRef.current.scale;
              node.baseY += dy / cameraRef.current.scale;
              node.x = node.baseX;
              node.y = node.baseY;
              node.vx = 0;
              node.vy = 0;
              layoutRevisionRef.current += 1;
              simAlphaRef.current = Math.max(simAlphaRef.current, 0.26);
              setHoveredPlanet(null);
              scheduleFrame();
            } else if (isPanningRef.current) {
              cameraRef.current.x -= dx / cameraRef.current.scale;
              cameraRef.current.y -= dy / cameraRef.current.scale;
              memoryRef.current.camera = { ...cameraRef.current };
              setHoveredPlanet(null);
              renderCanvas();
            }
            return;
          }

          const hit = hitTestNode(sx, sy);
          setHoveredPlanet(hit);
          if (hit || selectedNodeRef.current) {
            scheduleFrame();
          } else {
            renderCanvas();
          }
        }}
        onPointerUp={(e) => {
          const wasNode = draggedNodeRef.current;
          const wasClick = !movedBeyondClickRef.current;
          draggedNodeRef.current = null;
          isPanningRef.current = false;
          if (canvasRef.current) {
            canvasRef.current.style.cursor = wasNode ? 'pointer' : 'grab';
            if (canvasRef.current.hasPointerCapture(e.pointerId)) {
              canvasRef.current.releasePointerCapture(e.pointerId);
            }
          }
          if (wasNode && wasClick) {
            const now = performance.now();
            const prevClick = lastNodeClickRef.current;
            const isDoubleClick =
              prevClick.path === wasNode.path && now - prevClick.time <= 320;
            if (isDoubleClick) {
              lastNodeClickRef.current = { path: null, time: 0 };
              setSelectedPlanet(wasNode);
              onOpenDocRef.current(wasNode.path);
            } else {
              lastNodeClickRef.current = { path: wasNode.path, time: now };
              if (selectedNodeRef.current?.path === wasNode.path) {
                setSelectedPlanet(null);
              } else {
                setSelectedPlanet(wasNode);
              }
              scheduleFrame();
            }
          } else {
            scheduleFrame();
          }
        }}
        onPointerCancel={(e) => {
          draggedNodeRef.current = null;
          isPanningRef.current = false;
          movedBeyondClickRef.current = false;
          if (canvasRef.current) {
            canvasRef.current.style.cursor = 'grab';
            if (canvasRef.current.hasPointerCapture(e.pointerId)) {
              canvasRef.current.releasePointerCapture(e.pointerId);
            }
          }
          scheduleFrame();
        }}
        onLostPointerCapture={() => {
          if (!draggedNodeRef.current && !isPanningRef.current) return;
          draggedNodeRef.current = null;
          isPanningRef.current = false;
          movedBeyondClickRef.current = false;
          if (canvasRef.current) {
            canvasRef.current.style.cursor = 'grab';
          }
          scheduleFrame();
        }}
        onPointerLeave={() => {
          if (!draggedNodeRef.current && !isPanningRef.current && hoveredNodeRef.current) {
            setHoveredPlanet(null);
            renderCanvas();
          }
        }}
      />

      {/* 顶部左右分置悬浮仪器胶囊（无实时 backdrop-filter 回读） */}
      <div className="pointer-events-none absolute top-[14px] inset-x-4 z-10 flex items-center justify-between gap-3">
        <div
          className="pointer-events-auto h-[36px] px-3.5 rounded-full inline-flex items-center gap-2.5"
          style={capsuleSurfaceStyle}
        >
          {onExpandSidebar && (
            <>
              <button
                type="button"
                onClick={onExpandSidebar}
                title={t.kbFocusMode}
                aria-label={t.kbFocusMode}
                className="w-6 h-6 -ml-1.5 rounded-full inline-flex items-center justify-center hover:bg-[var(--hover)] ap-ease"
                style={{ color: 'var(--text-2)' }}
              >
                <PanelLeftOpen className="w-3.5 h-3.5" />
              </button>
              <span className="w-px h-3.5" style={{ background: 'var(--hairline-soft)' }} />
            </>
          )}
          <span
            className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold"
            style={{ color: 'var(--text-1)' }}
          >
            <PlanetOrbitIcon className="w-[15px] h-[15px]" style={{ color: 'var(--accent)' }} />
            <span>{t.kbPlanetTitle}</span>
          </span>
          <span className="w-px h-3.5" style={{ background: 'var(--hairline-soft)' }} />
          <div
            className="ap-din inline-flex items-center gap-2.5 text-[12px]"
            style={{ color: 'var(--text-3)' }}
          >
            <span>
              <strong className="font-semibold mr-0.5" style={{ color: 'var(--text-1)' }}>
                {visibleStats.docs}
              </strong>
              {t.kbPlanetUnitDocs}
            </span>
            <span>
              <strong className="font-semibold mr-0.5" style={{ color: 'var(--text-1)' }}>
                {visibleStats.edges}
              </strong>
              {t.kbPlanetUnitEdges}
            </span>
            <span>
              <strong className="font-semibold mr-0.5" style={{ color: 'var(--text-1)' }}>
                {visibleStats.galaxies}
              </strong>
              {t.kbPlanetUnitGalaxies}
            </span>
          </div>
        </div>

        <div className="pointer-events-auto flex items-center gap-2">
          {/* 搜索飞跃定位框 */}
          <div
            className="relative w-[216px]"
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="rounded-full h-[36px] flex items-center px-3 gap-2"
              style={capsuleSurfaceStyle}
            >
              <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-3)' }} />
              <input
                type="text"
                value={searchQuery}
                onFocus={() => setSearchOpen(Boolean(searchQuery.trim()))}
                onChange={(e) => {
                  const val = e.target.value;
                  setSearchQuery(val);
                  setSearchOpen(Boolean(val.trim()));
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setSearchOpen(false);
                    setSearchQuery('');
                  } else if (e.key === 'Enter' && searchHits.length > 0) {
                    handleFlyToNode(searchHits[0].path);
                  }
                }}
                placeholder={t.kbPlanetSearchPh}
                className="w-full bg-transparent border-0 outline-none text-[12.5px]"
                style={{ color: 'var(--text-1)' }}
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSearchOpen(false);
                  }}
                  className="w-4 h-4 rounded-full inline-flex items-center justify-center hover:bg-[var(--hover)]"
                  style={{ color: 'var(--text-3)' }}
                  aria-label={zh ? '清空搜索' : 'Clear search'}
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            {searchOpen && (
              <div
                className="absolute right-0 top-[42px] w-[284px] max-h-[260px] overflow-y-auto rounded-[16px] p-1.5 z-40"
                style={floatPanelSurfaceStyle}
              >
                {searchHits.length === 0 ? (
                  <div
                    className="py-3 text-center text-[12px]"
                    style={{ color: 'var(--text-3)' }}
                  >
                    {t.kbPlanetSearchEmpty}
                  </div>
                ) : (
                  searchHits.map((hit) => {
                    const gName =
                      galaxyAnchorMap.get(hit.galaxyId)?.name ?? t.kbWorkspaceRootLabel;
                    const subLabel = hit.folder ? `${gName} / ${hit.folder}` : gName;
                    return (
                      <button
                        key={hit.path}
                        type="button"
                        onClick={() => handleFlyToNode(hit.path)}
                        className="w-full px-2.5 py-1.5 rounded-[9px] text-left flex items-center justify-between gap-2 hover:bg-[var(--hover)] ap-ease"
                      >
                        <div className="min-w-0">
                          <div
                            className="text-[12.5px] font-medium truncate"
                            style={{ color: 'var(--text-1)' }}
                          >
                            {hit.title}
                          </div>
                          <div className="text-[10.5px] truncate" style={{ color: 'var(--text-3)' }}>
                            {subLabel}
                          </div>
                        </div>
                        <span
                          className="ap-din text-[11px] shrink-0"
                          style={{ color: 'var(--accent)' }}
                        >
                          {hit.inDegree + hit.outDegree}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            aria-pressed={ambientMotion}
            onClick={() => {
              setAmbientMotion((prev) => {
                const next = !prev;
                ambientMotionRef.current = next;
                memoryRef.current.ambientMotion = next;
                if (next) {
                  scheduleFrame();
                } else {
                  renderCanvas();
                }
                return next;
              });
            }}
            className="h-[36px] px-3.5 rounded-full inline-flex items-center gap-1.5 text-[12.2px] font-medium ap-ease active:scale-[0.97]"
            style={{
              ...capsuleSurfaceStyle,
              color: ambientMotion ? 'var(--accent)' : 'var(--text-2)',
            }}
          >
            <span
              className="w-1.5 h-1.5 rounded-full"
              style={{ background: ambientMotion ? 'var(--accent)' : 'var(--text-4)' }}
            />
            <span>{t.kbPlanetMotion}</span>
          </button>

          <button
            type="button"
            aria-pressed={hideOrphans}
            onClick={() => {
              setHideOrphans((prev) => {
                const next = !prev;
                hideOrphansRef.current = next;
                memoryRef.current.hideOrphans = next;
                syncVisibleNodesCache();
                if (
                  next &&
                  selectedNodeRef.current &&
                  selectedNodeRef.current.inNeighbors.size === 0 &&
                  selectedNodeRef.current.outNeighbors.size === 0
                ) {
                  setSelectedPlanet(null);
                }
                setHoveredPlanet(null);
                layoutRevisionRef.current += 1;
                simAlphaRef.current = 0.36;
                scheduleFrame();
                return next;
              });
            }}
            className="h-[36px] px-3.5 rounded-full inline-flex items-center gap-1.5 text-[12.2px] font-medium ap-ease active:scale-[0.97]"
            style={{
              ...capsuleSurfaceStyle,
              color: hideOrphans ? 'var(--accent)' : 'var(--text-2)',
            }}
          >
            <span
              className="w-1.5 h-1.5 rounded-full"
              style={{ background: hideOrphans ? 'var(--accent)' : 'var(--text-4)' }}
            />
            <span>{t.kbPlanetHideOrphans}</span>
          </button>

          <button
            type="button"
            onClick={handleFitAll}
            title={t.kbPlanetFitAll}
            className="h-[36px] px-3.5 rounded-full inline-flex items-center gap-1.5 text-[12.2px] font-medium ap-ease active:scale-[0.97]"
            style={{ ...capsuleSurfaceStyle, color: 'var(--text-2)' }}
          >
            <Maximize2 className="w-3.5 h-3.5" />
            <span>{t.kbPlanetFitAll}</span>
          </button>
        </div>
      </div>

      {/* 悬停星球旁侧双栏仪表读数卡 */}
      {hoveredInfo && (
        <div
          ref={hoverCardRef}
          className="pointer-events-none absolute z-30 w-[252px] rounded-[16px] px-3.5 py-3"
          style={floatPanelSurfaceStyle}
        >
          <div className="flex items-center justify-between gap-2 mb-1">
            <span
              className="inline-flex items-center gap-1.5 text-[11px] truncate"
              style={{ color: 'var(--text-3)' }}
            >
              <span
                className="w-1.5 h-1.5 rounded-full shrink-0"
                style={{ background: hoveredInfo.galaxyColor }}
              />
              <span className="truncate">
                {hoveredInfo.node.folder
                  ? `${hoveredInfo.galaxyName} / ${hoveredInfo.node.folder}`
                  : hoveredInfo.galaxyName}
              </span>
            </span>
            {openTabs.includes(hoveredInfo.node.path) && (
              <span
                className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full shrink-0"
                style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
              >
                {t.kbPlanetOpenedBadge}
              </span>
            )}
          </div>
          <div
            className="text-[14px] font-semibold leading-snug mb-2.5 break-words"
            style={{ color: 'var(--text-1)' }}
          >
            {hoveredInfo.node.title}
          </div>
          <div
            className="ap-din grid grid-cols-2 gap-2 px-2.5 py-2 rounded-[9px]"
            style={{ background: 'var(--field)' }}
          >
            <div>
              <div className="text-[10.5px]" style={{ color: 'var(--text-3)' }}>
                <span style={{ color: 'var(--accent)' }}>→</span> {t.kbPlanetOutLinks}
              </div>
              <div className="text-[16px] font-bold leading-tight" style={{ color: 'var(--accent)' }}>
                {hoveredInfo.node.outNeighbors.size}
              </div>
            </div>
            <div>
              <div className="text-[10.5px]" style={{ color: 'var(--text-3)' }}>
                <span style={{ color: 'var(--status-sky)' }}>←</span> {t.kbPlanetInLinks}
              </div>
              <div
                className="text-[16px] font-bold leading-tight"
                style={{ color: 'var(--status-sky)' }}
              >
                {hoveredInfo.node.inNeighbors.size}
              </div>
            </div>
          </div>
          <div
            className="mt-2 flex items-center justify-between text-[11px]"
            style={{ color: 'var(--text-3)' }}
          >
            <span>{resolveArchetypeText(hoveredInfo.node, zh)}</span>
            <span style={{ color: 'var(--accent)' }}>
              {hoveredInfo.isSelected ? t.kbPlanetSelectedOpenHint : t.kbPlanetClickOpenHint}
            </span>
          </div>
        </div>
      )}

      {/* 左下角星系一键巡航与双色燕尾微箭头图例舱 */}
      {galaxyAnchors.length > 0 && (
        <div
          className="absolute left-4 bottom-4 z-10 h-[34px] max-w-[calc(100%-172px)] px-3 rounded-full inline-flex items-center gap-3"
          style={capsuleSurfaceStyle}
        >
          <div className="inline-flex items-center gap-1 overflow-x-auto no-scrollbar">
            {galaxyAnchors.map((anchor) => {
              const color =
                paletteColors.galaxyColors[anchor.colorIndex % paletteColors.galaxyColors.length];
              return (
                <button
                  key={anchor.id}
                  type="button"
                  onClick={() => handleJumpGalaxy(anchor.id)}
                  className="h-6 px-2 rounded-full inline-flex items-center gap-1.5 text-[11.5px] whitespace-nowrap hover:bg-[var(--hover)] ap-ease shrink-0"
                  style={{ color: 'var(--text-2)' }}
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{ background: color }}
                  />
                  <span className="max-w-[132px] truncate">{anchor.name}</span>
                </button>
              );
            })}
          </div>
          <span className="w-px h-3.5 shrink-0" style={{ background: 'var(--hairline-soft)' }} />
          <div
            className="inline-flex items-center gap-2.5 text-[11.5px] shrink-0"
            style={{ color: 'var(--text-3)' }}
          >
            <span className="inline-flex items-center gap-1">
              <svg width="16" height="10" viewBox="0 0 18 10" fill="none" aria-hidden="true">
                <path d="M1 5h13" stroke="var(--accent)" strokeWidth="1.8" strokeLinecap="round" />
                <path d="M11.5 2L16 5l-4.5 3 1.2-3-1.2-3Z" fill="var(--accent)" />
              </svg>
              <span>{t.kbPlanetLegendOut}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <svg width="16" height="10" viewBox="0 0 18 10" fill="none" aria-hidden="true">
                <path
                  d="M17 5H4"
                  stroke="var(--status-sky)"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
                <path d="M6.5 2L2 5l4.5 3-1.2-3 1.2-3Z" fill="var(--status-sky)" />
              </svg>
              <span>{t.kbPlanetLegendIn}</span>
            </span>
          </div>
        </div>
      )}

      {/* 右下角精密缩放步进胶囊 */}
      <div
        className="absolute right-4 bottom-4 z-10 h-[34px] px-1.5 rounded-full inline-flex items-center gap-0.5"
        style={capsuleSurfaceStyle}
      >
        <button
          type="button"
          onClick={() => handleZoomStep(1 / 1.25)}
          aria-label={zh ? '缩小' : 'Zoom out'}
          className="w-[26px] h-[26px] rounded-full inline-flex items-center justify-center hover:bg-[var(--hover)]"
          style={{ color: 'var(--text-2)' }}
        >
          <Minus className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => handleZoomStep('reset')}
          title={zh ? '恢复 100% 缩放' : 'Reset zoom to 100%'}
          className="ap-din min-w-[44px] h-[26px] rounded-full text-[11.5px] font-semibold hover:bg-[var(--hover)]"
          style={{ color: 'var(--text-2)' }}
        >
          {zoomPercent}%
        </button>
        <button
          type="button"
          onClick={() => handleZoomStep(1.25)}
          aria-label={zh ? '放大' : 'Zoom in'}
          className="w-[26px] h-[26px] rounded-full inline-flex items-center justify-center hover:bg-[var(--hover)]"
          style={{ color: 'var(--text-2)' }}
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* 加载中 / 错误 / 全宇宙空态 / 隐藏孤星过滤空态 */}
      {loading && !graph && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div
            className="px-4 py-2 rounded-full text-[12.5px]"
            style={{ ...floatPanelSurfaceStyle, color: 'var(--text-2)' }}
          >
            {t.kbPlanetLoading}
          </div>
        </div>
      )}

      {error && (
        <div className="absolute inset-0 flex items-center justify-center p-6">
          <div
            className="max-w-sm rounded-[18px] p-5 text-center space-y-3"
            style={floatPanelSurfaceStyle}
          >
            <div className="text-[13.5px] font-semibold" style={{ color: 'var(--status-red)' }}>
              {error}
            </div>
            <button type="button" onClick={onRetry} className="ap-btn ap-btn-primary ap-btn-sm">
              {zh ? '重试' : 'Retry'}
            </button>
          </div>
        </div>
      )}

      {isUniverseEmpty && (
        <div className="absolute inset-0 flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-[18px]" style={floatPanelSurfaceStyle}>
            <EmptyState
              icon={<BookOpen className="w-8 h-8" strokeWidth={1.5} />}
              title={t.kbPlanetEmptyTitle}
              action={
                <div className="flex items-center justify-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={onCreateDoc}
                    className="ap-btn ap-btn-primary ap-btn-sm"
                  >
                    <FilePlus className="w-3.5 h-3.5" />
                    {t.kbNewDoc}
                  </button>
                  {isTauriRuntime() && onOpenFolder && (
                    <button type="button" onClick={onOpenFolder} className="ap-btn ap-btn-sm">
                      <FolderOpen className="w-3.5 h-3.5" />
                      {t.kbOpenExistingFolder}
                    </button>
                  )}
                </div>
              }
            />
          </div>
        </div>
      )}

      {isFilteredEmpty && (
        <div className="absolute inset-0 flex items-center justify-center p-6">
          <div
            className="max-w-sm rounded-[18px] p-5 text-center space-y-3"
            style={floatPanelSurfaceStyle}
          >
            <div className="text-[13px]" style={{ color: 'var(--text-2)' }}>
              {t.kbPlanetNoLinksTitle}
            </div>
            <button
              type="button"
              onClick={() => {
                hideOrphansRef.current = false;
                setHideOrphans(false);
                syncVisibleNodesCache();
                layoutRevisionRef.current += 1;
                scheduleFrame();
              }}
              className="ap-btn ap-btn-primary ap-btn-sm"
            >
              {t.kbPlanetShowAll}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default KnowledgePlanetView;
