import { escapeHtml } from '@/domain/markdown';

type KatexModule = typeof import('katex');

let katexLoader: Promise<KatexModule> | null = null;
let katexInlineCssPromise: Promise<string> | null = null;
const MATH_CACHE_MAX = 256;
const mathHtmlCache = new Map<string, string>();

/** 按需动态加载的 KaTeX woff2 字体地址映射表（仅导出含数学公式文档时才会触发拉取） */
const KATEX_WOFF2_LOADERS: Record<string, () => Promise<{ default: string }>> = {
  'KaTeX_AMS-Regular.woff2': () => import('katex/dist/fonts/KaTeX_AMS-Regular.woff2?url'),
  'KaTeX_Caligraphic-Bold.woff2': () => import('katex/dist/fonts/KaTeX_Caligraphic-Bold.woff2?url'),
  'KaTeX_Caligraphic-Regular.woff2': () =>
    import('katex/dist/fonts/KaTeX_Caligraphic-Regular.woff2?url'),
  'KaTeX_Fraktur-Bold.woff2': () => import('katex/dist/fonts/KaTeX_Fraktur-Bold.woff2?url'),
  'KaTeX_Fraktur-Regular.woff2': () => import('katex/dist/fonts/KaTeX_Fraktur-Regular.woff2?url'),
  'KaTeX_Main-Bold.woff2': () => import('katex/dist/fonts/KaTeX_Main-Bold.woff2?url'),
  'KaTeX_Main-BoldItalic.woff2': () => import('katex/dist/fonts/KaTeX_Main-BoldItalic.woff2?url'),
  'KaTeX_Main-Italic.woff2': () => import('katex/dist/fonts/KaTeX_Main-Italic.woff2?url'),
  'KaTeX_Main-Regular.woff2': () => import('katex/dist/fonts/KaTeX_Main-Regular.woff2?url'),
  'KaTeX_Math-BoldItalic.woff2': () => import('katex/dist/fonts/KaTeX_Math-BoldItalic.woff2?url'),
  'KaTeX_Math-Italic.woff2': () => import('katex/dist/fonts/KaTeX_Math-Italic.woff2?url'),
  'KaTeX_SansSerif-Bold.woff2': () => import('katex/dist/fonts/KaTeX_SansSerif-Bold.woff2?url'),
  'KaTeX_SansSerif-Italic.woff2': () => import('katex/dist/fonts/KaTeX_SansSerif-Italic.woff2?url'),
  'KaTeX_SansSerif-Regular.woff2': () =>
    import('katex/dist/fonts/KaTeX_SansSerif-Regular.woff2?url'),
  'KaTeX_Script-Regular.woff2': () => import('katex/dist/fonts/KaTeX_Script-Regular.woff2?url'),
  'KaTeX_Size1-Regular.woff2': () => import('katex/dist/fonts/KaTeX_Size1-Regular.woff2?url'),
  'KaTeX_Size2-Regular.woff2': () => import('katex/dist/fonts/KaTeX_Size2-Regular.woff2?url'),
  'KaTeX_Size3-Regular.woff2': () => import('katex/dist/fonts/KaTeX_Size3-Regular.woff2?url'),
  'KaTeX_Size4-Regular.woff2': () => import('katex/dist/fonts/KaTeX_Size4-Regular.woff2?url'),
  'KaTeX_Typewriter-Regular.woff2': () =>
    import('katex/dist/fonts/KaTeX_Typewriter-Regular.woff2?url'),
};

/** 将 ArrayBuffer 编码为 Base64 字符串，供导出离线内联 woff2 字体使用 */
function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/** 按需加载并内联 KaTeX 样式表与全部核心 woff2 数学字体（仅含公式文档导出时触发，任何字体拉取失败自动清缓存允许重试） */
export async function getInlineKatexCss(): Promise<string> {
  if (!katexInlineCssPromise) {
    const task = (async () => {
      const mod = await import('katex/dist/katex.min.css?raw');
      const raw = typeof mod.default === 'string' ? mod.default : '';
      if (!raw) return { css: '', complete: false };

      // 并发将本地打包的 woff2 字体转为 Data URI，替换所有 @font-face 中的外部路径
      const loaderEntries = Object.entries(KATEX_WOFF2_LOADERS);
      const fontEntries = await Promise.all(
        loaderEntries.map(async ([fileName, loadUrl]) => {
          try {
            const urlMod = await loadUrl();
            const fontUrl = urlMod.default;
            if (!fontUrl) return [fileName, ''] as const;
            if (fontUrl.startsWith('data:')) {
              return [fileName, fontUrl] as const;
            }
            const resp = await fetch(fontUrl);
            if (!resp.ok) return [fileName, ''] as const;
            const buf = await resp.arrayBuffer();
            return [fileName, `data:font/woff2;base64,${arrayBufferToBase64(buf)}`] as const;
          } catch {
            return [fileName, ''] as const;
          }
        }),
      );
      const dataUriMap = new Map<string, string>();
      for (const [name, uri] of fontEntries) {
        if (uri) dataUriMap.set(name, uri);
      }

      // 将每个 @font-face 精简为单个内联 woff2 源，剔除冗余 .woff / .ttf 外部引用
      const css = raw.replace(/@font-face\{([^}]*)\}/g, (_full, body: string) => {
        const woff2Match = body.match(/fonts\/(KaTeX_[^.)"']+\.woff2)/);
        if (!woff2Match) return '';
        const dataUri = dataUriMap.get(woff2Match[1]);
        if (!dataUri) return '';
        const cleaned = body.replace(
          /src:[^;]+(?:;|$)/,
          `src:url("${dataUri}") format("woff2");`,
        );
        return `@font-face{${cleaned}}`;
      });
      const complete = dataUriMap.size === loaderEntries.length && css.length > 0;
      return { css, complete };
    })()
      .then((res) => {
        if (!res.complete) {
          katexInlineCssPromise = null;
        }
        return res.css;
      })
      .catch(() => {
        katexInlineCssPromise = null;
        return '';
      });
    katexInlineCssPromise = task;
  }
  return katexInlineCssPromise;
}

/** 懒加载 KaTeX 引擎与对应样式表（仅在文档实际出现数学公式时触发，加载失败自动允许重试） */
export async function loadKatex(): Promise<KatexModule> {
  if (!katexLoader) {
    katexLoader = Promise.all([
      import('katex'),
      import('katex/dist/katex.min.css'),
    ])
      .then(([mod]) => (mod.default ? (mod.default as unknown as KatexModule) : mod))
      .catch((err) => {
        katexLoader = null;
        throw err;
      });
  }
  return katexLoader;
}

/** 异步渲染行内或块级 LaTeX 公式并写入有界 LRU 缓存 */
export async function renderMathToHtml(
  latex: string,
  displayMode: boolean,
): Promise<{ html: string; error: string | null }> {
  const src = (latex || '').trim();
  if (!src) {
    return { html: '', error: null };
  }
  const key = `${displayMode ? 'D' : 'I'}\u0000${src}`;
  const cached = mathHtmlCache.get(key);
  if (cached !== undefined) {
    mathHtmlCache.delete(key);
    mathHtmlCache.set(key, cached);
    return { html: cached, error: null };
  }

  try {
    const katex = await loadKatex();
    // 开启 throwOnError 以捕获精确单行 KaTeX ParseError 语法诊断，供编辑态实时反馈并保留上次有效渲染
    const html = katex.renderToString(src, {
      displayMode,
      throwOnError: true,
      strict: 'ignore',
      trust: false,
      output: 'html',
    });
    mathHtmlCache.set(key, html);
    if (mathHtmlCache.size > MATH_CACHE_MAX) {
      const oldest = mathHtmlCache.keys().next().value;
      if (oldest !== undefined) mathHtmlCache.delete(oldest);
    }
    return { html, error: null };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const singleLineMsg = rawMsg.replace(/^KaTeX parse error:\s*/i, '').replace(/\s+/g, ' ').trim();
    return {
      html: `<code class="ap-math-error">${escapeHtml(src)}</code>`,
      error: singleLineMsg || rawMsg,
    };
  }
}

/** 同步读取已缓存的数学公式渲染结果（命中时避免闪烁） */
export function peekCachedMathHtml(latex: string, displayMode: boolean): string | null {
  const src = (latex || '').trim();
  if (!src) return '';
  const key = `${displayMode ? 'D' : 'I'}\u0000${src}`;
  return mathHtmlCache.get(key) ?? null;
}
