import { resolveDocRelativeLink } from './docs';
import { isCodeFenceClose, matchCodeFenceStart, type CodeFenceState } from './markdown';

/** 知识星球在页签栏与会话中使用的唯一保留虚拟路径（与工作区禁前导 `.` 及外部 `.ext/` 零冲突） */
export const KNOWLEDGE_PLANET_TAB_PATH = '.planet';

/** 判断指定页签或文档路径是否为「知识星球」虚拟页签 */
export function isKnowledgePlanetTab(path: string | null | undefined): boolean {
  return path === KNOWLEDGE_PLANET_TAB_PATH;
}

/** 知识星球星系元信息（对应工作区或在线外部挂载根） */
export interface KnowledgeGraphGalaxy {
  id: string;
  name: string;
  kind: 'workspace' | 'folder' | 'file' | string;
  rootId: string | null;
  docCount: number;
}

/** 知识星球节点信息（严格以真实文档为唯一维度） */
export interface KnowledgeGraphNode {
  path: string;
  rootId: string | null;
  galaxyId: string;
  relPath: string;
  folder: string;
  title: string;
  isPdf: boolean;
  updatedAt: number;
  size: number;
  inDegree: number;
  outDegree: number;
}

/** 知识星球有向引用边 */
export interface KnowledgeGraphEdge {
  source: string;
  target: string;
  weight: number;
}

/** 后端或演示模式返回的知识星球快照载荷 */
export interface KnowledgeGraphPayload {
  galaxies: KnowledgeGraphGalaxy[];
  nodes: KnowledgeGraphNode[];
  edges: KnowledgeGraphEdge[];
}

/** 星球三维天体形态分类 */
export type PlanetArchetype = 'gas-giant' | 'terrestrial' | 'rocky' | 'crystal';

/** 单个星系的引力锚点坐标与估算包络半径 */
export interface PlanetGalaxyAnchor {
  id: string;
  name: string;
  kind: string;
  docCount: number;
  cx: number;
  cy: number;
  approxRadius: number;
  colorIndex: number;
}

/** 前端模拟态下的星球节点完整属性 */
export interface PlanetLayoutNode extends KnowledgeGraphNode {
  seed: number;
  baseX: number;
  baseY: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  planetArchetype: PlanetArchetype;
  hasRing: boolean;
  ringTilt: number;
  hasMoon: boolean;
  moonSpeed: number;
  moonPhase: number;
  driftAmpX: number;
  driftAmpY: number;
  driftFreq: number;
  driftPhase: number;
  spinSpeed: number;
  hoverScale: number;
  outNeighbors: Set<string>;
  inNeighbors: Set<string>;
}

/** 画布相机视口状态 */
export interface PlanetCameraState {
  x: number;
  y: number;
  scale: number;
}

/** 标题碰撞检测屏幕包围盒 */
export interface PlanetLabelBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** 从知识星球点击文档后的页签流转结果 */
export interface PlanetDocOpenResult {
  openTabs: string[];
  activeDocPath: string;
  planetPreviewTabPath: string | null;
  secondaryDocPath: string | null;
  reusedSlot: boolean;
  clearedDuplicateSecondary: boolean;
}

/** 在普通文档视图打开右侧双文档对照副栏后的页签流转结果 */
export interface SecondaryDocOpenResult {
  openTabs: string[];
  planetPreviewTabPath: string | null;
  secondaryDocPath: string | null;
  removedPreviewSlot: boolean;
}

const MAX_OPEN_TABS = 24;

/** 超过上限时淘汰最早的非固定、非当前激活、非 `.planet` 页签 */
function trimTabsOverflow(
  tabs: string[],
  pinnedTabs: string[],
  keepPath: string,
): string[] {
  const next = [...tabs];
  while (next.length > MAX_OPEN_TABS) {
    const dropIdx = next.findIndex(
      (p) => p !== keepPath && !isKnowledgePlanetTab(p) && !pinnedTabs.includes(p),
    );
    if (dropIdx < 0) break;
    next.splice(dropIdx, 1);
  }
  return next;
}

/**
 * 计算从「知识星球」单击目标文档时的页签状态流转：
 * 1. 若右侧双文档对照副栏已打开同一个文件，后打开的主栏接管并关闭重复副栏；
 * 2. 若目标文件已在打开页签中且并非当前临时浏览槽，保留既有位置与持久态，绝不降级为临时槽；
 * 3. 若目标文件尚未打开且存在未编辑未固定的旧临时槽，原地替换该槽位防止页签栏膨胀。
 */
export function applyPlanetDocOpenTransition(params: {
  openTabs: string[];
  pinnedTabs: string[];
  planetPreviewTabPath: string | null;
  secondaryDocPath: string | null;
  targetPath: string;
}): PlanetDocOpenResult {
  const { openTabs, pinnedTabs, planetPreviewTabPath, secondaryDocPath, targetPath } = params;
  const clearedDuplicateSecondary = secondaryDocPath === targetPath;
  const nextSecondary = clearedDuplicateSecondary ? null : secondaryDocPath;

  // 早已在页签栏打开且并非当前临时浏览槽的文档直接激活，保留原顺序与原有临时槽状态
  if (openTabs.includes(targetPath) && targetPath !== planetPreviewTabPath) {
    return {
      openTabs: [...openTabs],
      activeDocPath: targetPath,
      planetPreviewTabPath,
      secondaryDocPath: nextSecondary,
      reusedSlot: false,
      clearedDuplicateSecondary,
    };
  }

  const isTargetPinned = pinnedTabs.includes(targetPath);
  const hasReusableSlot = Boolean(
    planetPreviewTabPath &&
      !isKnowledgePlanetTab(planetPreviewTabPath) &&
      openTabs.includes(planetPreviewTabPath) &&
      !pinnedTabs.includes(planetPreviewTabPath),
  );

  if (isTargetPinned) {
    let nextTabs = [...openTabs];
    let nextPreview = planetPreviewTabPath;
    if (hasReusableSlot && planetPreviewTabPath && planetPreviewTabPath !== targetPath) {
      nextTabs = nextTabs.filter((p) => p !== planetPreviewTabPath);
      nextPreview = null;
    }
    if (!nextTabs.includes(targetPath)) {
      nextTabs.push(targetPath);
    }
    return {
      openTabs: nextTabs,
      activeDocPath: targetPath,
      planetPreviewTabPath: nextPreview,
      secondaryDocPath: nextSecondary,
      reusedSlot: false,
      clearedDuplicateSecondary,
    };
  }

  if (hasReusableSlot && planetPreviewTabPath) {
    if (planetPreviewTabPath === targetPath) {
      return {
        openTabs: [...openTabs],
        activeDocPath: targetPath,
        planetPreviewTabPath: targetPath,
        secondaryDocPath: nextSecondary,
        reusedSlot: false,
        clearedDuplicateSecondary,
      };
    }
    const replaced: string[] = [];
    for (const tab of openTabs) {
      if (tab === targetPath) continue;
      if (tab === planetPreviewTabPath) {
        replaced.push(targetPath);
      } else {
        replaced.push(tab);
      }
    }
    return {
      openTabs: trimTabsOverflow(replaced, pinnedTabs, targetPath),
      activeDocPath: targetPath,
      planetPreviewTabPath: targetPath,
      secondaryDocPath: nextSecondary,
      reusedSlot: true,
      clearedDuplicateSecondary,
    };
  }

  // 无可复用槽位（首次从星球打开，或上一个临时槽已因编辑/固定转正）
  const nextTabs = openTabs.filter((p) => p !== targetPath);
  const planetIdx = nextTabs.indexOf(KNOWLEDGE_PLANET_TAB_PATH);
  if (planetIdx >= 0) {
    nextTabs.splice(planetIdx + 1, 0, targetPath);
  } else {
    nextTabs.push(targetPath);
  }
  return {
    openTabs: trimTabsOverflow(nextTabs, pinnedTabs, targetPath),
    activeDocPath: targetPath,
    planetPreviewTabPath: targetPath,
    secondaryDocPath: nextSecondary,
    reusedSlot: false,
    clearedDuplicateSecondary,
  };
}

/**
 * 计算在普通文档视图将目标文档选入右侧「双文档对照」时的状态协同：
 * 若非激活位置恰好躺着同一个文件的未编辑星球临时槽，按「后打开覆盖前打开」移除虚占槽位。
 */
export function applySecondaryDocOpenTransition(params: {
  openTabs: string[];
  pinnedTabs: string[];
  planetPreviewTabPath: string | null;
  activeDocPath: string | null;
  targetPath: string | null;
}): SecondaryDocOpenResult {
  const { openTabs, pinnedTabs, planetPreviewTabPath, activeDocPath, targetPath } = params;
  if (!targetPath) {
    return {
      openTabs,
      planetPreviewTabPath,
      secondaryDocPath: targetPath,
      removedPreviewSlot: false,
    };
  }
  const shouldRemove =
    planetPreviewTabPath === targetPath &&
    activeDocPath !== targetPath &&
    !pinnedTabs.includes(targetPath) &&
    openTabs.includes(targetPath);
  if (!shouldRemove) {
    return {
      openTabs,
      planetPreviewTabPath,
      secondaryDocPath: targetPath,
      removedPreviewSlot: false,
    };
  }
  return {
    openTabs: openTabs.filter((p) => p !== targetPath),
    planetPreviewTabPath: null,
    secondaryDocPath: targetPath,
    removedPreviewSlot: true,
  };
}

/** 重命名文档或目录后同步映射星球临时浏览槽路径 */
export function remapPlanetPreviewPath(
  previewPath: string | null,
  oldRelPath: string,
  newRelPath: string,
  isDir: boolean,
): string | null {
  if (!previewPath) return null;
  if (previewPath === oldRelPath) return newRelPath;
  if (isDir && previewPath.startsWith(`${oldRelPath}/`)) {
    return `${newRelPath}/${previewPath.slice(oldRelPath.length + 1)}`;
  }
  return previewPath;
}

/** 删除文档或目录后同步清理星球临时浏览槽路径 */
export function prunePlanetPreviewPath(
  previewPath: string | null,
  deletedRelPath: string,
  isDir: boolean,
): string | null {
  if (!previewPath) return null;
  if (previewPath === deletedRelPath) return null;
  if (isDir && previewPath.startsWith(`${deletedRelPath}/`)) return null;
  return previewPath;
}

/** 计算字符串对应的稳定正整数种子，确保文档增删后老星球天体特征不跳变 */
export function hashPathToSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 100000 + 1;
}

/** 生成确定性伪随机数（0 ~ 1） */
export function seededNoise(seed: number): number {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/** 知识星球相机最小与最大缩放倍率（18% 全景星图 ~ 500% 局部精细巡航） */
export const MIN_PLANET_ZOOM = 0.18;
export const MAX_PLANET_ZOOM = 5.0;

/**
 * 计算非线性语义缩放下的星球世界绘制缩放因子：
 * - 缩小看全图（scale <= 1）时轻度托底（scale^-0.18），避免百级星图下小星球缩成不可见像素点；
 * - 放大看局部（scale > 1）时按幂次收敛（scale^-0.58），使星球屏幕间距随放大线性大幅敞开，球体仅温和增大，越放大越疏朗。
 */
export function computePlanetVisualScale(cameraScale: number): number {
  if (cameraScale <= 1) {
    return Math.pow(Math.max(MIN_PLANET_ZOOM, cameraScale), -0.18);
  }
  return Math.pow(cameraScale, -0.58);
}

/** 按文档入/出链核心度分类天体形态与计算物理基准半径（6.8px ~ 21px，严格控制星环枢纽比例） */
export function classifyPlanetArchetype(node: Pick<KnowledgeGraphNode, 'isPdf' | 'inDegree' | 'outDegree'>): {
  radius: number;
  planetArchetype: PlanetArchetype;
  hasRing: boolean;
  hasMoon: boolean;
} {
  const totalDeg = node.inDegree + node.outDegree;
  const weight = node.inDegree * 2.6 + node.outDegree * 0.95;
  const radius = Math.min(21, 6.8 + Math.pow(weight, 0.64) * 2.35);

  if (node.isPdf) {
    return { radius, planetArchetype: 'crystal', hasRing: false, hasMoon: false };
  }
  // 仅真正高被引核心权威节点配戴双层行星环，杜绝仅出链多的普通目录页滥发星环挤占画面
  if (node.inDegree >= 4 || (node.inDegree >= 2 && weight >= 11.5)) {
    return {
      radius,
      planetArchetype: 'gas-giant',
      hasRing: true,
      hasMoon: node.inDegree >= 5,
    };
  }
  if (totalDeg >= 2) {
    return {
      radius,
      planetArchetype: 'terrestrial',
      hasRing: false,
      hasMoon: true,
    };
  }
  return {
    radius,
    planetArchetype: 'rocky',
    hasRing: false,
    hasMoon: false,
  };
}

/** 为同一世界中的自有工作区与全部在线外部根分配互不重叠的星系引力中心 */
export function computeGalaxyAnchors(
  galaxies: KnowledgeGraphGalaxy[],
): PlanetGalaxyAnchor[] {
  if (galaxies.length === 0) return [];
  const anchors: PlanetGalaxyAnchor[] = [];

  const wsIdx = galaxies.findIndex((g) => g.kind === 'workspace' || g.id === 'workspace');
  const ordered = [...galaxies];
  if (wsIdx > 0) {
    const [ws] = ordered.splice(wsIdx, 1);
    ordered.unshift(ws);
  }

  const first = ordered[0];
  const firstRadius =
    first.kind === 'file' ? 56 : Math.max(160, 110 + Math.sqrt(Math.max(1, first.docCount)) * 88);
  anchors.push({
    id: first.id,
    name: first.name,
    kind: first.kind,
    docCount: first.docCount,
    cx: 0,
    cy: 0,
    approxRadius: firstRadius,
    colorIndex: 0,
  });

  // 其余在线外部星系按黄金角环绕主星系外圈排布，匹配舒展后的星系真实包络半径避免相互侵入
  const GOLDEN_ANGLE = 2.399963229728653;
  for (let i = 1; i < ordered.length; i += 1) {
    const g = ordered[i];
    const approxRadius =
      g.kind === 'file' ? 56 : Math.max(140, 96 + Math.sqrt(Math.max(1, g.docCount)) * 84);
    const orbitGap = 220 + (i > 4 ? Math.floor((i - 1) / 4) * 220 : 0);
    let dist = firstRadius + approxRadius + orbitGap;
    const baseAngle = -Math.PI / 6 + (i - 1) * GOLDEN_ANGLE;

    let cx = Math.cos(baseAngle) * dist * 1.16;
    let cy = Math.sin(baseAngle) * dist * 0.9;

    // 轻量碰撞推开，保障外部星系较多时星际航道依然宽阔清晰
    for (let attempt = 0; attempt < 28; attempt += 1) {
      let overlaps = false;
      for (const prev of anchors) {
        const minCenterDist = prev.approxRadius + approxRadius + 200;
        if (Math.hypot(cx - prev.cx, cy - prev.cy) < minCenterDist) {
          overlaps = true;
          break;
        }
      }
      if (!overlaps) break;
      dist += 110;
      cx = Math.cos(baseAngle) * dist * 1.16;
      cy = Math.sin(baseAngle) * dist * 0.9;
    }

    anchors.push({
      id: g.id,
      name: g.name,
      kind: g.kind,
      docCount: g.docCount,
      cx,
      cy,
      approxRadius,
      colorIndex: i,
    });
  }

  return anchors;
}

/** 创建或增量合并星球布局节点（已有文档保留物理平衡锚点，避免保存时全图重排炸开） */
export function buildPlanetLayoutNodes(
  payload: KnowledgeGraphPayload,
  anchors: PlanetGalaxyAnchor[],
  prevNodes?: Map<string, PlanetLayoutNode>,
): { nodes: PlanetLayoutNode[]; nodeMap: Map<string, PlanetLayoutNode> } {
  const anchorMap = new Map(anchors.map((a) => [a.id, a]));
  const grouped = new Map<string, KnowledgeGraphNode[]>();
  for (const n of payload.nodes) {
    const list = grouped.get(n.galaxyId) ?? [];
    list.push(n);
    grouped.set(n.galaxyId, list);
  }

  const nodes: PlanetLayoutNode[] = [];
  const nodeMap = new Map<string, PlanetLayoutNode>();

  for (const [galaxyId, groupNodes] of grouped.entries()) {
    const anchor = anchorMap.get(galaxyId);
    const gCx = anchor ? anchor.cx : 0;
    const gCy = anchor ? anchor.cy : 0;
    const isSingleFile = anchor?.kind === 'file' || groupNodes.length === 1;

    groupNodes.forEach((raw, idx) => {
      const seed = hashPathToSeed(raw.path);
      const spec = classifyPlanetArchetype(raw);
      const existing = prevNodes?.get(raw.path);

      let baseX = gCx;
      let baseY = gCy;
      let x = gCx;
      let y = gCy;
      if (existing) {
        baseX = existing.baseX;
        baseY = existing.baseY;
        x = existing.x;
        y = existing.y;
      } else if (!isSingleFile) {
        // 按费马黄金角螺旋赋予充裕初始间距（随星系节点规模自适应舒展，避免大星系扎堆）
        const goldenAngle = 2.399963229728653;
        const angle = idx * goldenAngle;
        const spacing = 72 + Math.min(24, Math.sqrt(groupNodes.length) * 1.15);
        const ring = 58 + Math.sqrt(idx + 1) * spacing;
        baseX = gCx + Math.cos(angle) * ring * 1.12;
        baseY = gCy + Math.sin(angle) * ring * 0.92;
        x = baseX;
        y = baseY;
      }

      const layoutNode: PlanetLayoutNode = {
        ...raw,
        seed,
        baseX,
        baseY,
        x,
        y,
        vx: existing ? existing.vx : 0,
        vy: existing ? existing.vy : 0,
        radius: spec.radius,
        planetArchetype: spec.planetArchetype,
        hasRing: spec.hasRing,
        ringTilt: -0.38 + (seededNoise(seed * 5) - 0.5) * 0.52,
        hasMoon: spec.hasMoon,
        moonSpeed: 0.45 + seededNoise(seed * 9) * 0.45,
        moonPhase: seededNoise(seed * 17) * Math.PI * 2,
        driftAmpX: 3.2 + seededNoise(seed * 19) * 4.4,
        driftAmpY: 2.6 + seededNoise(seed * 23) * 3.8,
        driftFreq: 0.32 + seededNoise(seed * 29) * 0.32,
        driftPhase: seededNoise(seed * 31) * Math.PI * 2,
        spinSpeed: 8 + seededNoise(seed * 37) * 10,
        hoverScale: existing ? existing.hoverScale : 1,
        outNeighbors: new Set<string>(),
        inNeighbors: new Set<string>(),
      };
      nodes.push(layoutNode);
      nodeMap.set(raw.path, layoutNode);
    });
  }

  for (const edge of payload.edges) {
    const src = nodeMap.get(edge.source);
    const dst = nodeMap.get(edge.target);
    if (src && dst && src !== dst && src.galaxyId === dst.galaxyId) {
      src.outNeighbors.add(dst.path);
      dst.inNeighbors.add(src.path);
    }
  }

  return { nodes, nodeMap };
}

/**
 * 执行一帧多星系空间网格力导向布局步进（近距哈希网格近似 O(N)，兼顾大目录性能与零文字挤占）。
 * 返回本帧节点最大位移速度，供静止自动休眠判断。
 */
export function stepPlanetLayout(params: {
  nodes: PlanetLayoutNode[];
  edges: KnowledgeGraphEdge[];
  nodeMap: Map<string, PlanetLayoutNode>;
  anchorMap: Map<string, PlanetGalaxyAnchor>;
  alpha: number;
  draggedPath: string | null;
}): number {
  const { nodes, edges, nodeMap, anchorMap, alpha, draggedPath } = params;
  if (nodes.length === 0 || alpha <= 0.002) return 0;

  // 对中大规模星图启用宽格空间分桶，避免全对全 O(N²) 扫描同时提供充足排斥半径
  const useGrid = nodes.length > 80;
  const cellSize = 360;

  const applyPairRepulsion = (a: PlanetLayoutNode, b: PlanetLayoutNode) => {
    let dx = b.baseX - a.baseX;
    let dy = b.baseY - a.baseY;
    let distSq = dx * dx + dy * dy;
    if (distSq < 1) {
      dx = 0.8;
      dy = 0.6;
      distSq = 1;
    }
    const sameGalaxy = a.galaxyId === b.galaxyId;
    const cutoff = sameGalaxy ? 640 : 480;
    if (distSq > cutoff * cutoff) return;
    const dist = Math.sqrt(distSq);
    const strength = sameGalaxy ? 12000 : 14500;
    let force = (strength * alpha) / distSq;
    const spanA = a.radius * (a.hasRing ? 1.75 : 1.15);
    const spanB = b.radius * (b.hasRing ? 1.75 : 1.15);
    const minGap = spanA + spanB + 118;
    if (dist < minGap) {
      force += (minGap - dist) * 0.24 * alpha;
    }
    const fx = (dx / dist) * force;
    const fy = (dy / dist) * force;
    if (a.path !== draggedPath) {
      a.vx -= fx * 1.1;
      a.vy -= fy * 0.94;
    }
    if (b.path !== draggedPath) {
      b.vx += fx * 1.1;
      b.vy += fy * 0.94;
    }
  };

  if (useGrid) {
    // 使用安全整数网格键与半平面 4 个正向单向邻居偏移，零字符串拼接、零 split 与零 Set 查重
    const GRID_OFFSET = 16384;
    const GRID_STRIDE = 32768;
    const HALF_NEIGHBORS: ReadonlyArray<readonly [number, number]> = [
      [1, 0],
      [-1, 1],
      [0, 1],
      [1, 1],
    ];
    const grid = new Map<number, PlanetLayoutNode[]>();
    for (const node of nodes) {
      const gx = Math.floor(node.baseX / cellSize) + GRID_OFFSET;
      const gy = Math.floor(node.baseY / cellSize) + GRID_OFFSET;
      const key = gx * GRID_STRIDE + gy;
      const bucket = grid.get(key);
      if (bucket) {
        bucket.push(node);
      } else {
        grid.set(key, [node]);
      }
    }
    for (const [key, bucket] of grid.entries()) {
      for (let i = 0; i < bucket.length; i += 1) {
        for (let j = i + 1; j < bucket.length; j += 1) {
          applyPairRepulsion(bucket[i], bucket[j]);
        }
      }
      const gx = Math.floor(key / GRID_STRIDE);
      const gy = key - gx * GRID_STRIDE;
      for (let nIdx = 0; nIdx < HALF_NEIGHBORS.length; nIdx += 1) {
        const [ox, oy] = HALF_NEIGHBORS[nIdx];
        const other = grid.get((gx + ox) * GRID_STRIDE + (gy + oy));
        if (!other) continue;
        for (let i = 0; i < bucket.length; i += 1) {
          for (let j = 0; j < other.length; j += 1) {
            applyPairRepulsion(bucket[i], other[j]);
          }
        }
      }
    }
  } else {
    for (let i = 0; i < nodes.length; i += 1) {
      for (let j = i + 1; j < nodes.length; j += 1) {
        applyPairRepulsion(nodes[i], nodes[j]);
      }
    }
  }

  for (const edge of edges) {
    const src = nodeMap.get(edge.source);
    const dst = nodeMap.get(edge.target);
    if (!src || !dst || src === dst || src.galaxyId !== dst.galaxyId) continue;
    const dx = dst.baseX - src.baseX;
    const dy = dst.baseY - src.baseY;
    const dist = Math.sqrt(dx * dx + dy * dy) || 1;
    const degreeSpread = Math.min(96, (src.outNeighbors.size + dst.inNeighbors.size) * 4.5);
    const ideal = 225 + (src.radius + dst.radius) * 2.4 + degreeSpread;
    const pull = (dist - ideal) * 0.018 * alpha;
    const fx = (dx / dist) * pull;
    const fy = (dy / dist) * pull;
    if (src.path !== draggedPath) {
      src.vx += fx;
      src.vy += fy;
    }
    if (dst.path !== draggedPath) {
      dst.vx -= fx;
      dst.vy -= fy;
    }
  }

  let maxSpeed = 0;
  for (const node of nodes) {
    if (node.path === draggedPath) continue;
    const anchor = anchorMap.get(node.galaxyId);
    if (anchor) {
      // 包络内采用极低向心引力防止百级节点向圆心塌缩成团，仅在越出包络外沿时温和收拢边界
      const cdx = anchor.cx - node.baseX;
      const cdy = anchor.cy - node.baseY;
      const centerDist = Math.hypot(cdx, cdy);
      const softEnvelope = anchor.approxRadius * 0.85;
      const gravityK = centerDist > softEnvelope ? 0.0072 : 0.0016;
      node.vx += cdx * gravityK * alpha;
      node.vy += cdy * gravityK * alpha;
    }
    node.vx *= 0.78;
    node.vy *= 0.78;
    node.baseX += node.vx;
    node.baseY += node.vy;
    const spd = Math.abs(node.vx) + Math.abs(node.vy);
    if (spd > maxSpeed) maxSpeed = spd;
  }
  return maxSpeed;
}

/** 计算包容全部可见星球的适配全图相机视角 */
export function computeFitAllCamera(
  nodes: PlanetLayoutNode[],
  viewportWidth: number,
  viewportHeight: number,
): PlanetCameraState {
  if (nodes.length === 0 || viewportWidth <= 0 || viewportHeight <= 0) {
    return { x: 0, y: 0, scale: 0.92 };
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    const pad = n.radius + (n.hasRing ? 28 : 16);
    if (n.baseX - pad < minX) minX = n.baseX - pad;
    if (n.baseX + pad > maxX) maxX = n.baseX + pad;
    if (n.baseY - pad < minY) minY = n.baseY - pad;
    if (n.baseY + pad > maxY) maxY = n.baseY + pad;
  }
  const worldW = Math.max(240, maxX - minX + 160);
  const worldH = Math.max(200, maxY - minY + 160);
  const usableW = Math.max(200, viewportWidth - 88);
  const usableH = Math.max(160, viewportHeight - 130);
  const rawScale = Math.min(usableW / worldW, usableH / worldH);
  const scale = Math.max(MIN_PLANET_ZOOM, Math.min(1.25, rawScale));
  return {
    x: (minX + maxX) / 2,
    y: (minY + maxY) / 2,
    scale,
  };
}

/** 计算二次贝塞尔微曲引力弧线控制点（双向互引自动分离为双轨环） */
export function computeArcControlPoint(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  isMutual: boolean,
): { cx: number; cy: number } {
  const mx = (x0 + x1) / 2;
  const my = (y0 + y1) / 2;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.sqrt(dx * dx + dy * dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const bend = isMutual ? Math.min(30, len * 0.16) : Math.min(18, len * 0.09);
  return { cx: mx + nx * bend, cy: my + ny * bend };
}

/** 采样二次贝塞尔曲线在参数 u (0~1) 处的坐标与单位切线方向 */
export function sampleQuadraticBezier(
  x0: number,
  y0: number,
  cx: number,
  cy: number,
  x1: number,
  y1: number,
  u: number,
): { x: number; y: number; ux: number; uy: number } {
  const inv = 1 - u;
  const x = inv * inv * x0 + 2 * inv * u * cx + u * u * x1;
  const y = inv * inv * y0 + 2 * inv * u * cy + u * u * y1;
  const tx = 2 * inv * (cx - x0) + 2 * u * (x1 - cx);
  const ty = 2 * inv * (cy - y0) + 2 * u * (y1 - cy);
  const len = Math.sqrt(tx * tx + ty * ty) || 1;
  return { x, y, ux: tx / len, uy: ty / len };
}

/** 判断标题屏幕包围盒是否与已绘制的高权重标题碰撞重叠 */
export function doesLabelBoxOverlap(
  box: PlanetLabelBox,
  placed: PlanetLabelBox[],
): boolean {
  for (const prev of placed) {
    const hitX = box.left < prev.right + 6 && box.right > prev.left - 6;
    const hitY = box.top < prev.bottom + 3 && box.bottom > prev.top - 3;
    if (hitX && hitY) return true;
  }
  return false;
}

/** 屏幕像素坐标转换至知识星球世界坐标 */
export function screenToWorld(
  sx: number,
  sy: number,
  viewportWidth: number,
  viewportHeight: number,
  camera: PlanetCameraState,
): { x: number; y: number } {
  return {
    x: (sx - viewportWidth / 2) / camera.scale + camera.x,
    y: (sy - viewportHeight / 2) / camera.scale + camera.y,
  };
}

/** 知识星球世界坐标转换至屏幕像素坐标 */
export function worldToScreen(
  wx: number,
  wy: number,
  viewportWidth: number,
  viewportHeight: number,
  camera: PlanetCameraState,
): { x: number; y: number } {
  return {
    x: (wx - camera.x) * camera.scale + viewportWidth / 2,
    y: (wy - camera.y) * camera.scale + viewportHeight / 2,
  };
}

/** 反向按方括号深度配对，判断 `](...)` 前缀是否为 Markdown 图片语法（支持嵌套方括号） */
function isImageBracketPrefix(line: string, closeBracketIdx: number): boolean {
  let depth = 1;
  for (let i = closeBracketIdx - 1; i >= 0; i -= 1) {
    const ch = line[i];
    if (ch === ']') {
      depth += 1;
    } else if (ch === '[') {
      depth -= 1;
      if (depth === 0) {
        return i > 0 && line[i - 1] === '!';
      }
    }
  }
  return false;
}

/** 查找 Markdown 链接 `](...)` 匹配的闭合右括号索引（支持 `<含空格路径>`、成对括号与引号标题） */
function findLinkCloseParen(slice: string): number {
  let idx = 0;
  let parenDepth = 0;
  let inAngle = false;
  let quoteChar = '';
  while (idx < slice.length) {
    const ch = slice[idx];
    if (quoteChar) {
      if (ch === '\\') {
        idx += 2;
        continue;
      }
      if (ch === quoteChar) quoteChar = '';
      idx += 1;
      continue;
    }
    if (inAngle) {
      if (ch === '>') inAngle = false;
      idx += 1;
      continue;
    }
    if (ch === '<' && idx === 0) {
      inAngle = true;
      idx += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quoteChar = ch;
      idx += 1;
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
    } else if (ch === ')') {
      if (parenDepth === 0) return idx;
      parenDepth -= 1;
    }
    idx += 1;
  }
  return -1;
}

/** 剥离 Markdown 链接目标括号内的 `<...>` 包裹与可选尾部标题（`"title"` / `'title'`） */
function unwrapLinkTarget(rawInside: string): string {
  const trimmed = rawInside.trim();
  if (trimmed.startsWith('<')) {
    const closeAngle = trimmed.indexOf('>');
    if (closeAngle > 0) {
      return trimmed.slice(1, closeAngle).trim();
    }
  }
  const titleMatch = trimmed.match(/^(.*?)\s+(?:"[^"]*"|'[^']*')\s*$/);
  if (titleMatch) {
    return titleMatch[1].trim();
  }
  return trimmed;
}

/** 纯浏览器/演示沙箱模式下从 Markdown 正文提取同根相对文档链接目标（与 Rust 端解析口径对齐） */
export function extractMarkdownDocTargets(
  fromRelPath: string,
  content: string,
): string[] {
  const results: string[] = [];
  const lines = (content || '').replace(/\r\n?/g, '\n').split('\n');
  let fence: CodeFenceState | null = null;

  for (const line of lines) {
    if (fence) {
      if (isCodeFenceClose(line, fence)) fence = null;
      continue;
    }
    const start = matchCodeFenceStart(line);
    if (start) {
      fence = start;
      continue;
    }

    let cursor = 0;
    while (cursor < line.length) {
      // 跳过单/多反引号行内代码，避免将示例语法误识别为真实文档引用
      if (line[cursor] === '`') {
        let tickCount = 0;
        while (cursor + tickCount < line.length && line[cursor + tickCount] === '`') {
          tickCount += 1;
        }
        let search = cursor + tickCount;
        let foundEnd = -1;
        while (search < line.length) {
          if (line[search] === '`') {
            let closeTicks = 0;
            while (search + closeTicks < line.length && line[search + closeTicks] === '`') {
              closeTicks += 1;
            }
            if (closeTicks === tickCount) {
              foundEnd = search + closeTicks;
              break;
            }
            search += closeTicks;
            continue;
          }
          search += 1;
        }
        cursor = foundEnd >= 0 ? foundEnd : cursor + tickCount;
        continue;
      }

      if (line[cursor] === ']' && cursor + 1 < line.length && line[cursor + 1] === '(') {
        if (!isImageBracketPrefix(line, cursor)) {
          const closeRel = findLinkCloseParen(line.slice(cursor + 2));
          if (closeRel >= 0) {
            const rawInside = line.slice(cursor + 2, cursor + 2 + closeRel);
            const rawTarget = unwrapLinkTarget(rawInside);
            const resolved = resolveDocRelativeLink(fromRelPath, rawTarget);
            if (resolved?.targetDocRelPath) {
              results.push(resolved.targetDocRelPath);
            }
            cursor += 2 + closeRel + 1;
            continue;
          }
        }
      }
      cursor += 1;
    }
  }
  return results;
}
