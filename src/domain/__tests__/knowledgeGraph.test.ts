import { describe, expect, it } from 'vitest';
import {
  KNOWLEDGE_PLANET_TAB_PATH,
  MIN_PLANET_ZOOM,
  applyPlanetDocOpenTransition,
  applySecondaryDocOpenTransition,
  buildPlanetLayoutNodes,
  classifyPlanetArchetype,
  computeFitAllCamera,
  computeGalaxyAnchors,
  computePlanetVisualScale,
  doesLabelBoxOverlap,
  extractMarkdownDocTargets,
  prunePlanetPreviewPath,
  remapPlanetPreviewPath,
  stepPlanetLayout,
  type KnowledgeGraphPayload,
} from '../knowledgeGraph';

describe('knowledgeGraph tab slot transitions', () => {
  it('opens first doc in a reusable slot right next to .planet and overwrites it on next click', () => {
    const first = applyPlanetDocOpenTransition({
      openTabs: ['a.md', KNOWLEDGE_PLANET_TAB_PATH],
      pinnedTabs: [],
      planetPreviewTabPath: null,
      secondaryDocPath: null,
      targetPath: 'b.md',
    });
    expect(first.openTabs).toEqual(['a.md', KNOWLEDGE_PLANET_TAB_PATH, 'b.md']);
    expect(first.activeDocPath).toBe('b.md');
    expect(first.planetPreviewTabPath).toBe('b.md');
    expect(first.reusedSlot).toBe(false);

    const second = applyPlanetDocOpenTransition({
      openTabs: first.openTabs,
      pinnedTabs: [],
      planetPreviewTabPath: first.planetPreviewTabPath,
      secondaryDocPath: null,
      targetPath: 'c.md',
    });
    expect(second.openTabs).toEqual(['a.md', KNOWLEDGE_PLANET_TAB_PATH, 'c.md']);
    expect(second.activeDocPath).toBe('c.md');
    expect(second.planetPreviewTabPath).toBe('c.md');
    expect(second.reusedSlot).toBe(true);
  });

  it('keeps promoted (edited or pinned) tab and opens a new reusable slot', () => {
    const next = applyPlanetDocOpenTransition({
      openTabs: ['a.md', KNOWLEDGE_PLANET_TAB_PATH, 'b.md'],
      pinnedTabs: ['b.md'],
      planetPreviewTabPath: 'b.md',
      secondaryDocPath: null,
      targetPath: 'c.md',
    });
    expect(next.openTabs).toEqual(['a.md', KNOWLEDGE_PLANET_TAB_PATH, 'c.md', 'b.md']);
    expect(next.planetPreviewTabPath).toBe('c.md');
  });

  it('clears duplicate secondary compare pane when opening the same file from planet', () => {
    const res = applyPlanetDocOpenTransition({
      openTabs: ['a.md', KNOWLEDGE_PLANET_TAB_PATH],
      pinnedTabs: [],
      planetPreviewTabPath: null,
      secondaryDocPath: 'dup.md',
      targetPath: 'dup.md',
    });
    expect(res.secondaryDocPath).toBeNull();
    expect(res.clearedDuplicateSecondary).toBe(true);
    expect(res.activeDocPath).toBe('dup.md');

    const keepOther = applyPlanetDocOpenTransition({
      openTabs: ['a.md', KNOWLEDGE_PLANET_TAB_PATH],
      pinnedTabs: [],
      planetPreviewTabPath: null,
      secondaryDocPath: 'other.md',
      targetPath: 'target.md',
    });
    expect(keepOther.secondaryDocPath).toBe('other.md');
    expect(keepOther.clearedDuplicateSecondary).toBe(false);
  });

  it('preserves already-open unpinned and pinned tabs without downgrading them to preview slot', () => {
    const existingUnpinned = applyPlanetDocOpenTransition({
      openTabs: ['existing.md', KNOWLEDGE_PLANET_TAB_PATH, 'prev.md'],
      pinnedTabs: [],
      planetPreviewTabPath: 'prev.md',
      secondaryDocPath: 'existing.md',
      targetPath: 'existing.md',
    });
    expect(existingUnpinned.openTabs).toEqual(['existing.md', KNOWLEDGE_PLANET_TAB_PATH, 'prev.md']);
    expect(existingUnpinned.planetPreviewTabPath).toBe('prev.md');
    expect(existingUnpinned.activeDocPath).toBe('existing.md');
    expect(existingUnpinned.reusedSlot).toBe(false);
    expect(existingUnpinned.secondaryDocPath).toBeNull();
    expect(existingUnpinned.clearedDuplicateSecondary).toBe(true);

    const existingWithoutSlot = applyPlanetDocOpenTransition({
      openTabs: ['existing.md', KNOWLEDGE_PLANET_TAB_PATH],
      pinnedTabs: [],
      planetPreviewTabPath: null,
      secondaryDocPath: null,
      targetPath: 'existing.md',
    });
    expect(existingWithoutSlot.openTabs).toEqual(['existing.md', KNOWLEDGE_PLANET_TAB_PATH]);
    expect(existingWithoutSlot.planetPreviewTabPath).toBeNull();
    expect(existingWithoutSlot.activeDocPath).toBe('existing.md');

    const pinnedTarget = applyPlanetDocOpenTransition({
      openTabs: ['pin.md', KNOWLEDGE_PLANET_TAB_PATH, 'prev.md'],
      pinnedTabs: ['pin.md'],
      planetPreviewTabPath: 'prev.md',
      secondaryDocPath: null,
      targetPath: 'pin.md',
    });
    expect(pinnedTarget.openTabs).toEqual(['pin.md', KNOWLEDGE_PLANET_TAB_PATH, 'prev.md']);
    expect(pinnedTarget.planetPreviewTabPath).toBe('prev.md');
    expect(pinnedTarget.activeDocPath).toBe('pin.md');
  });

  it('removes stale inactive preview slot when secondary compare pane opens the same file later', () => {
    const res = applySecondaryDocOpenTransition({
      openTabs: ['main.md', KNOWLEDGE_PLANET_TAB_PATH, 'preview.md'],
      pinnedTabs: [],
      planetPreviewTabPath: 'preview.md',
      activeDocPath: 'main.md',
      targetPath: 'preview.md',
    });
    expect(res.openTabs).toEqual(['main.md', KNOWLEDGE_PLANET_TAB_PATH]);
    expect(res.planetPreviewTabPath).toBeNull();
    expect(res.removedPreviewSlot).toBe(true);
  });

  it('remaps and prunes preview tab path on rename and delete', () => {
    expect(remapPlanetPreviewPath('dir/a.md', 'dir', 'moved', true)).toBe('moved/a.md');
    expect(remapPlanetPreviewPath('dir/a.md', 'dir/a.md', 'dir/b.md', false)).toBe('dir/b.md');
    expect(prunePlanetPreviewPath('dir/a.md', 'dir', true)).toBeNull();
    expect(prunePlanetPreviewPath('other.md', 'dir', true)).toBe('other.md');
  });
});

describe('knowledgeGraph layout and optics', () => {
  it('separates multiple galaxies without overlap and converges layout simulation', () => {
    const payload: KnowledgeGraphPayload = {
      galaxies: [
        { id: 'workspace', name: 'workspace', kind: 'workspace', rootId: null, docCount: 3 },
        { id: 'ext1', name: 'ext-handbook', kind: 'folder', rootId: 'ext1', docCount: 2 },
      ],
      nodes: [
        {
          path: 'hub.md',
          rootId: null,
          galaxyId: 'workspace',
          relPath: 'hub.md',
          folder: '',
          title: '枢纽',
          isPdf: false,
          updatedAt: 1,
          size: 10,
          inDegree: 4,
          outDegree: 1,
        },
        {
          path: 'a.md',
          rootId: null,
          galaxyId: 'workspace',
          relPath: 'a.md',
          folder: '',
          title: 'A',
          isPdf: false,
          updatedAt: 1,
          size: 10,
          inDegree: 0,
          outDegree: 1,
        },
        {
          path: 'spec.pdf',
          rootId: null,
          galaxyId: 'workspace',
          relPath: 'spec.pdf',
          folder: '',
          title: 'spec.pdf',
          isPdf: true,
          updatedAt: 1,
          size: 10,
          inDegree: 1,
          outDegree: 0,
        },
        {
          path: '.ext/ext1/guide.md',
          rootId: 'ext1',
          galaxyId: 'ext1',
          relPath: 'guide.md',
          folder: '',
          title: '指南',
          isPdf: false,
          updatedAt: 1,
          size: 10,
          inDegree: 0,
          outDegree: 1,
        },
        {
          path: '.ext/ext1/detail.md',
          rootId: 'ext1',
          galaxyId: 'ext1',
          relPath: 'detail.md',
          folder: '',
          title: '细节',
          isPdf: false,
          updatedAt: 1,
          size: 10,
          inDegree: 1,
          outDegree: 0,
        },
      ],
      edges: [
        { source: 'a.md', target: 'hub.md', weight: 1 },
        { source: 'hub.md', target: 'spec.pdf', weight: 1 },
        { source: '.ext/ext1/guide.md', target: '.ext/ext1/detail.md', weight: 1 },
      ],
    };

    const anchors = computeGalaxyAnchors(payload.galaxies);
    expect(anchors).toHaveLength(2);
    expect(
      Math.hypot(anchors[1].cx - anchors[0].cx, anchors[1].cy - anchors[0].cy),
    ).toBeGreaterThan(anchors[0].approxRadius + anchors[1].approxRadius);

    const { nodes, nodeMap } = buildPlanetLayoutNodes(payload, anchors);
    const hub = nodeMap.get('hub.md')!;
    const pdf = nodeMap.get('spec.pdf')!;
    expect(classifyPlanetArchetype(hub).planetArchetype).toBe('gas-giant');
    expect(classifyPlanetArchetype(hub).hasRing).toBe(true);
    expect(classifyPlanetArchetype(pdf).planetArchetype).toBe('crystal');

    const anchorMap = new Map(anchors.map((a) => [a.id, a]));
    let alpha = 1;
    let lastSpeed = Infinity;
    for (let i = 0; i < 120; i += 1) {
      lastSpeed = stepPlanetLayout({
        nodes,
        edges: payload.edges,
        nodeMap,
        anchorMap,
        alpha,
        draggedPath: null,
      });
      alpha *= 0.96;
    }
    expect(lastSpeed).toBeLessThan(1.5);

    const cam = computeFitAllCamera(nodes, 1280, 720);
    expect(cam.scale).toBeGreaterThanOrEqual(MIN_PLANET_ZOOM);
    expect(cam.scale).toBeLessThanOrEqual(1.25);

    // 验证非线性语义缩放：放大相机时屏幕像素距离拉开速度显著大于星球像素半径增长速度
    const s100 = 1.0 * computePlanetVisualScale(1.0);
    const s260 = 2.6 * computePlanetVisualScale(2.6);
    const s500 = 5.0 * computePlanetVisualScale(5.0);
    expect(s260).toBeGreaterThan(s100);
    expect(s260).toBeLessThan(1.65);
    expect(s500).toBeLessThan(2.1);

    // 验证仅出链多而无入链的目录页不会泛滥生成双层行星环
    const indexDocSpec = classifyPlanetArchetype({ isPdf: false, inDegree: 0, outDegree: 10 });
    expect(indexDocSpec.hasRing).toBe(false);

    // 验证两千级节点整数空间网格排布稳定无越界 NaN
    const bigGalaxies = [{ id: 'workspace', name: 'ws', kind: 'workspace', rootId: null, docCount: 2000 }];
    const bigAnchors = computeGalaxyAnchors(bigGalaxies);
    const bigRawNodes = Array.from({ length: 2000 }, (_, i) => ({
      path: `doc-${i}.md`,
      rootId: null,
      galaxyId: 'workspace',
      relPath: `doc-${i}.md`,
      folder: '',
      title: `Doc ${i}`,
      isPdf: false,
      updatedAt: 1,
      size: 10,
      inDegree: i % 10 === 0 ? 3 : 0,
      outDegree: i % 5 === 0 ? 2 : 0,
    }));
    const bigLayout = buildPlanetLayoutNodes(
      { galaxies: bigGalaxies, nodes: bigRawNodes, edges: [] },
      bigAnchors,
    );
    const bigSpeed = stepPlanetLayout({
      nodes: bigLayout.nodes,
      edges: [],
      nodeMap: bigLayout.nodeMap,
      anchorMap: new Map(bigAnchors.map((a) => [a.id, a])),
      alpha: 0.6,
      draggedPath: null,
    });
    expect(Number.isFinite(bigSpeed)).toBe(true);
    expect(bigLayout.nodes.every((n) => Number.isFinite(n.baseX) && Number.isFinite(n.baseY))).toBe(
      true,
    );

    expect(
      doesLabelBoxOverlap(
        { left: 10, right: 80, top: 10, bottom: 28 },
        [{ left: 70, right: 140, top: 14, bottom: 32 }],
      ),
    ).toBe(true);
    expect(
      doesLabelBoxOverlap(
        { left: 10, right: 60, top: 10, bottom: 28 },
        [{ left: 100, right: 160, top: 10, bottom: 28 }],
      ),
    ).toBe(false);
  });

  it('extracts relative markdown doc targets while skipping fences, inline code, and images', () => {
    const md = [
      '参见 [架构](./arch.md#总览) 和 [手册](../guide.pdf)',
      '成对括号 [设计 (v1)](./设计 (v1).md "标题 (说明)") 与尖括号 [笔记](<./带 空格.md> "title")',
      '![img](../attachments/pic.md)',
      '![外层[内]](../skip-nested-img.md)',
      '行内 `[跳过](./skip.md)` 与双反引号 `` `[再跳](./skip2.md)` `` 示例',
      '```md',
      '[围栏跳过](./fence.md)',
      '```',
    ].join('\n');
    expect(extractMarkdownDocTargets('docs/note.md', md)).toEqual([
      'docs/arch.md',
      'guide.pdf',
      'docs/设计 (v1).md',
      'docs/带 空格.md',
    ]);
  });
});
