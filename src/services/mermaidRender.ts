import { DEFAULT_POETIC_SKIN, normalizePoeticSkinId, type PoeticSkinId } from '@/domain/types';
import { getPoeticThemePreset } from '@/domain/poeticThemes';

type MermaidApi = (typeof import('mermaid'))['default'];

let mermaidLoader: Promise<MermaidApi> | null = null;
let lastInitializedKey: string | null = null;
let renderSeq = 0;
/** 串行化全局 mermaid.initialize + render 队列，避免深色预览与浅色导出并发渲染互相污染主题 */
let mermaidRenderQueue: Promise<unknown> = Promise.resolve();

const MERMAID_CACHE_MAX = 96;
const mermaidSvgCache = new Map<string, string>();

/** 为指定明暗极性与诗境构造匹配的 Mermaid 主题配置（暖纸/暗夜/省墨均融入当前纸面） */
function buildMermaidThemeConfig(theme: 'light' | 'dark', skin: PoeticSkinId) {
  const fontFamily =
    '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Segoe UI", sans-serif';

  if (skin === 'frost-night') {
    return {
      startOnLoad: false,
      securityLevel: 'strict' as const,
      theme: 'base' as const,
      themeVariables: {
        darkMode: true,
        background: '#2E3440',
        primaryColor: '#3B4252',
        primaryTextColor: '#ECEFF4',
        primaryBorderColor: '#88C0D0',
        secondaryColor: '#252A34',
        secondaryTextColor: '#D8DEE9',
        secondaryBorderColor: '#4C566A',
        tertiaryColor: '#212630',
        tertiaryTextColor: '#C8D0DF',
        tertiaryBorderColor: '#3D4556',
        lineColor: '#88C0D0',
        textColor: '#ECEFF4',
        mainBkg: '#3B4252',
        nodeBorder: '#88C0D0',
        clusterBkg: '#252A34',
        clusterBorder: '#4C566A',
        edgeLabelBackground: '#262B36',
        noteBkgColor: '#353C4A',
        noteTextColor: '#ECEFF4',
        noteBorderColor: '#88C0D0',
      },
      fontFamily,
      suppressErrorRendering: true,
    };
  }

  if (skin === 'nautical') {
    if (theme === 'dark') {
      return {
        startOnLoad: false,
        securityLevel: 'strict' as const,
        theme: 'base' as const,
        themeVariables: {
          darkMode: true,
          background: '#1F2A35',
          primaryColor: '#263544',
          primaryTextColor: '#EDF3F7',
          primaryBorderColor: '#4A647B',
          secondaryColor: '#1B2733',
          secondaryTextColor: '#D6E2EC',
          secondaryBorderColor: '#3B5164',
          tertiaryColor: '#162029',
          tertiaryTextColor: '#ABBBC8',
          tertiaryBorderColor: '#314252',
          lineColor: '#88A2B6',
          textColor: '#EDF3F7',
          mainBkg: '#263544',
          nodeBorder: '#4A647B',
          clusterBkg: '#17212B',
          clusterBorder: '#35495B',
          edgeLabelBackground: '#1A2530',
          noteBkgColor: '#293744',
          noteTextColor: '#EDF3F7',
          noteBorderColor: '#4A647B',
        },
        fontFamily,
        suppressErrorRendering: true,
      };
    }
    return {
      startOnLoad: false,
      securityLevel: 'strict' as const,
      theme: 'default' as const,
      fontFamily,
      suppressErrorRendering: true,
    };
  }

  const preset = getPoeticThemePreset(skin);
  const pal = preset.exportPalette;
  const nodeBg = skin === 'pure-print' ? '#FFFFFF' : pal.subtleBg;
  const clusterBg = skin === 'pure-print' ? '#FFFFFF' : preset.surfaceBg;
  return {
    startOnLoad: false,
    securityLevel: 'strict' as const,
    theme: 'base' as const,
    themeVariables: {
      darkMode: false,
      background: preset.surfaceBg,
      primaryColor: nodeBg,
      primaryTextColor: pal.text1,
      primaryBorderColor: preset.accent,
      secondaryColor: preset.surfaceBg,
      secondaryTextColor: pal.text2,
      secondaryBorderColor: pal.border,
      tertiaryColor: clusterBg,
      tertiaryTextColor: pal.text2,
      tertiaryBorderColor: pal.border,
      lineColor: pal.text2,
      textColor: pal.text1,
      mainBkg: nodeBg,
      nodeBorder: preset.accent,
      clusterBkg: clusterBg,
      clusterBorder: pal.border,
      edgeLabelBackground: preset.surfaceBg,
      noteBkgColor: nodeBg,
      noteTextColor: pal.text1,
      noteBorderColor: preset.accent,
    },
    fontFamily,
    suppressErrorRendering: true,
  };
}

/** 懒加载 Mermaid 图表引擎（仅在文档存在 mermaid 代码块并进入视口时触发，失败自动允许重试） */
async function loadMermaid(theme: 'light' | 'dark', skin: PoeticSkinId): Promise<MermaidApi> {
  if (!mermaidLoader) {
    mermaidLoader = import('mermaid')
      .then((m) => m.default)
      .catch((err) => {
        mermaidLoader = null;
        throw err;
      });
  }
  const mermaid = await mermaidLoader;
  const initKey = `${theme}:${skin}`;
  if (lastInitializedKey !== initKey) {
    lastInitializedKey = initKey;
    mermaid.initialize(buildMermaidThemeConfig(theme, skin));
  }
  return mermaid;
}

/** 获取当前文档生效主题（light 或 dark） */
export function resolveCurrentThemeMode(): 'light' | 'dark' {
  if (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark') {
    return 'dark';
  }
  return 'light';
}

/** 获取当前文档生效的诗境主题标识（缺省为海月潮生） */
export function resolveCurrentSkinId(): PoeticSkinId {
  if (typeof document !== 'undefined') {
    return normalizePoeticSkinId(document.documentElement.dataset.skin);
  }
  return DEFAULT_POETIC_SKIN;
}

/** 同步检查缓存中是否已有对应主题与诗境下的 Mermaid SVG 产物，避免分屏输入闪烁 */
export function peekCachedMermaidSvg(
  code: string,
  theme: 'light' | 'dark',
  skin?: PoeticSkinId,
): string | null {
  const effectiveSkin = normalizePoeticSkinId(skin);
  const key = `${theme}\u0000${effectiveSkin}\u0000${(code || '').trim()}`;
  return mermaidSvgCache.get(key) ?? null;
}

/** 异步渲染 Mermaid 源码为安全 SVG 并写入有界 LRU 缓存 */
export async function renderMermaidToSvg(
  code: string,
  theme: 'light' | 'dark',
  skin?: PoeticSkinId,
): Promise<{ svg: string; error: string | null }> {
  const src = (code || '').trim();
  if (!src) {
    return { svg: '', error: null };
  }
  const effectiveSkin = normalizePoeticSkinId(skin);
  const key = `${theme}\u0000${effectiveSkin}\u0000${src}`;
  const cached = mermaidSvgCache.get(key);
  if (cached !== undefined) {
    mermaidSvgCache.delete(key);
    mermaidSvgCache.set(key, cached);
    return { svg: cached, error: null };
  }

  const task = async (): Promise<{ svg: string; error: string | null }> => {
    // 排队轮到本任务时再检查一次缓存，避免重复渲染相同图谱
    const hitAfterWait = mermaidSvgCache.get(key);
    if (hitAfterWait !== undefined) {
      return { svg: hitAfterWait, error: null };
    }
    try {
      const mermaid = await loadMermaid(theme, effectiveSkin);
      renderSeq += 1;
      const id = `ap-mermaid-${Date.now()}-${renderSeq}`;
      const result = await mermaid.render(id, src);
      const svg = result.svg || '';
      mermaidSvgCache.set(key, svg);
      if (mermaidSvgCache.size > MERMAID_CACHE_MAX) {
        const oldest = mermaidSvgCache.keys().next().value;
        if (oldest !== undefined) mermaidSvgCache.delete(oldest);
      }
      return { svg, error: null };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { svg: '', error: message };
    }
  };

  const scheduled = mermaidRenderQueue.then(task, task);
  mermaidRenderQueue = scheduled.then(
    () => undefined,
    () => undefined,
  );
  return scheduled;
}

/** 解析 SVG 矢量图的逻辑尺寸，为 2× 高清光栅化提供精确画布宽高 */
function extractSvgDimensions(svgMarkup: string): { width: number; height: number } {
  const parser = new DOMParser();
  const doc = parser.parseFromString(svgMarkup, 'image/svg+xml');
  const svgEl = doc.querySelector('svg');
  if (!svgEl) return { width: 800, height: 480 };

  const viewBox = svgEl.getAttribute('viewBox');
  if (viewBox) {
    const nums = viewBox
      .trim()
      .split(/[\s,]+/)
      .map(Number)
      .filter((n) => Number.isFinite(n));
    if (nums.length === 4 && nums[2] > 0 && nums[3] > 0) {
      return { width: Math.ceil(nums[2]), height: Math.ceil(nums[3]) };
    }
  }
  const rawW = parseFloat(svgEl.getAttribute('width') || '');
  const rawH = parseFloat(svgEl.getAttribute('height') || '');
  return {
    width: Number.isFinite(rawW) && rawW > 0 ? Math.ceil(rawW) : 800,
    height: Number.isFinite(rawH) && rawH > 0 ? Math.ceil(rawH) : 480,
  };
}

/** 将已渲染的 Mermaid SVG 图表光栅化为 2× 高清 PNG Blob */
export async function renderMermaidSvgToPngBlob(
  svgMarkup: string,
  theme: 'light' | 'dark',
  skin?: PoeticSkinId,
): Promise<Blob> {
  const { width, height } = extractSvgDimensions(svgMarkup);
  const pad = 20;
  const fullW = width + pad * 2;
  const fullH = height + pad * 2;
  const scale = fullW * 2 > 4096 || fullH * 2 > 4096 ? 1 : 2;
  const preset = getPoeticThemePreset(skin);
  const bg = theme === 'dark' ? preset.surfaceBgDark : preset.surfaceBg;

  const normalizedSvg = svgMarkup.includes('xmlns=')
    ? svgMarkup
    : svgMarkup.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(normalizedSvg)}`;

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('无法加载 Mermaid SVG 图像'));
    el.src = dataUrl;
  });

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(fullW * scale);
  canvas.height = Math.round(fullH * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建图表离屏画布');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);
  ctx.drawImage(img, pad, pad, width, height);

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('编码 Mermaid PNG 图片失败'));
    }, 'image/png');
  });
}

/** 将 Mermaid 图表复制为剪贴板高清 PNG 图片（受限环境自动降级复制 SVG 源码） */
export async function copyMermaidSvgAsPng(
  svgMarkup: string,
  theme: 'light' | 'dark',
  skin?: PoeticSkinId,
): Promise<'png' | 'svg'> {
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    try {
      const pngBlob = await renderMermaidSvgToPngBlob(svgMarkup, theme, skin);
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
      return 'png';
    } catch {
      // 某些 WebView 沙箱限制写入图片项，安全降级复制 SVG 源码
    }
  }
  await navigator.clipboard?.writeText(svgMarkup);
  return 'svg';
}
