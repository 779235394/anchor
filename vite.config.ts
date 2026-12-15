import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import fs from 'node:fs';
import path from 'node:path';

/** 开发态按需响应、构建态静默拷贝 `pdfjs-dist/cmaps` 离线中文字符映射表，零污染源码仓库 */
function pdfCmapsAssetPlugin(): Plugin {
  const cmapsSrcDir = path.resolve(__dirname, 'node_modules/pdfjs-dist/cmaps');
  let outDir = path.resolve(__dirname, process.env.VITE_OUT_DIR || 'dist');
  return {
    name: 'anchor-pdf-cmaps-assets',
    configResolved(cfg) {
      outDir = path.resolve(cfg.root, cfg.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use('/pdf-cmaps', (req, res, next) => {
        const cleanName = path.basename((req.url || '').split('?')[0] || '');
        if (!cleanName || !cleanName.endsWith('.bcmap')) {
          next();
          return;
        }
        const filePath = path.join(cmapsSrcDir, cleanName);
        if (!fs.existsSync(filePath)) {
          next();
          return;
        }
        res.setHeader('Content-Type', 'application/octet-stream');
        fs.createReadStream(filePath).pipe(res);
      });
    },
    closeBundle() {
      if (!fs.existsSync(cmapsSrcDir)) return;
      const targetDir = path.join(outDir, 'pdf-cmaps');
      fs.mkdirSync(targetDir, { recursive: true });
      for (const name of fs.readdirSync(cmapsSrcDir)) {
        if (!name.endsWith('.bcmap')) continue;
        fs.copyFileSync(path.join(cmapsSrcDir, name), path.join(targetDir, name));
      }
    },
  };
}

const host = process.env.TAURI_DEV_HOST;

/** 按需动态加载的 16 门扩展代码高亮语言正则（匹配 ESM `es/languages/` 与 CJS `lib/languages/` 路径，排除出 vendor-lowlight 主包） */
const LAZY_HLJS_LANG_RE =
  /\/node_modules\/highlight\.js\/(?:lib|es)\/languages\/(latex|lua|dart|powershell|nginx|graphql|r|scala|perl|elixir|haskell|objectivec|makefile|groovy|protobuf|cmake)\.js(?:$|\?)/;

/**
 * 为多窗口、知识库重引擎与移动端配置稳定的三级按需分包策略：
 * - 第 0 级（待办/看板/小窗/便签/剪贴板/截图）零预载重型编辑器依赖；
 * - 第 1/2 级（CodeMirror 6 / lowlight / KaTeX）拆为独立异步分包；
 * - 16 门冷门高亮语言与 Mermaid 保留原生动态拆分特性，避免打包成单一大文件。
 */
function resolveManualChunk(id: string): string | undefined {
  const normalized = id.replace(/\\/g, '/');
  if (!normalized.includes('/node_modules/')) return undefined;
  if (LAZY_HLJS_LANG_RE.test(normalized)) {
    return undefined;
  }
  if (
    normalized.includes('/node_modules/@tiptap/extension-code-block-lowlight/') ||
    normalized.includes('/node_modules/lowlight/') ||
    normalized.includes('/node_modules/highlight.js/')
  ) {
    return 'vendor-lowlight';
  }
  if (normalized.includes('/node_modules/@tiptap/') || normalized.includes('/node_modules/prosemirror-')) {
    return 'vendor-tiptap';
  }
  if (normalized.includes('/node_modules/@codemirror/') || normalized.includes('/node_modules/@lezer/')) {
    return 'vendor-codemirror';
  }
  if (normalized.includes('/node_modules/katex/')) {
    // 将导出专用的 katex.min.css?raw 保持独立懒加载分包，避免常规公式预览多下载 27 KB 冗余字符串
    if (normalized.includes('?raw')) {
      return undefined;
    }
    return 'vendor-katex';
  }
  if (
    normalized.includes('/node_modules/react/') ||
    normalized.includes('/node_modules/react-dom/') ||
    normalized.includes('/node_modules/scheduler/')
  ) {
    return 'vendor-react';
  }
  if (normalized.includes('/node_modules/lucide-react/')) {
    return 'vendor-icons';
  }
  if (normalized.includes('/node_modules/qrcode/')) {
    return 'vendor-qrcode';
  }
  if (normalized.includes('/node_modules/pdfjs-dist/')) {
    return 'vendor-pdf';
  }
  if (normalized.includes('/node_modules/@tauri-apps/')) {
    return 'vendor-tauri';
  }
  return undefined;
}

export default defineConfig({
  base: process.env.VITE_BASE_PATH || '/',
  plugins: [react(), tailwindcss(), pdfCmapsAssetPlugin()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  build: {
    outDir: process.env.VITE_OUT_DIR || 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'index.html'),
        mobile: path.resolve(__dirname, 'mobile.html'),
      },
      output: {
        manualChunks: resolveManualChunk,
      },
    },
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: 'ws',
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
});
