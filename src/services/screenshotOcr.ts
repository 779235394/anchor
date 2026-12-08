import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { LogicalRect } from '@/domain/screenshot';
import type {
  LocalTranslationRoutePayload,
  NativeTranslateResult,
  OcrResult,
  TranslationDownloadProgress,
  TranslationEngineInfo,
  TranslationLangCode,
  TranslationLangPackStatus,
} from '@/domain/screenshotOcr';
import type {
  WorkerInboundMessage,
  WorkerOutboundMessage,
  WorkerStepPayload,
} from '@/workers/bergamotTranslate.worker';
import { isTauriRuntime } from './storage';

interface LocalRouteCheckResult {
  ok: boolean;
  route?: LocalTranslationRoutePayload;
  missingLangs: TranslationLangCode[];
  error?: string;
}

export interface MacosDownloadResult {
  ok: boolean;
  cancelled: boolean;
  error?: string;
}

let cachedEngineInfo: TranslationEngineInfo | null = null;
let workerInstance: Worker | null = null;
let workerWasmLoaded = false;
let workerLoadedDirections = new Set<string>();
let workerMsgSeq = 1;
const pendingWorkerRequests = new Map<
  number,
  {
    resolve: (res: WorkerOutboundMessage) => void;
    reject: (err: Error) => void;
  }
>();

function ensureWorker(): Worker {
  if (!workerInstance) {
    workerInstance = new Worker(
      new URL('../workers/bergamotTranslate.worker.ts', import.meta.url),
      { type: 'module' },
    );
    workerInstance.addEventListener('message', (ev: MessageEvent<WorkerOutboundMessage>) => {
      const msg = ev.data;
      workerWasmLoaded = msg.wasmLoaded;
      workerLoadedDirections = new Set(msg.loadedDirections);
      const pending = pendingWorkerRequests.get(msg.id);
      if (pending) {
        pendingWorkerRequests.delete(msg.id);
        pending.resolve(msg);
      }
    });
    workerInstance.addEventListener('error', (ev) => {
      const err = new Error(ev.message || '离线翻译 Worker 异常');
      for (const p of pendingWorkerRequests.values()) {
        p.reject(err);
      }
      pendingWorkerRequests.clear();
      workerInstance?.terminate();
      workerInstance = null;
      workerWasmLoaded = false;
      workerLoadedDirections.clear();
    });
  }
  return workerInstance;
}

function sendWorkerMessage(
  msg: WorkerInboundMessage,
  transfer: Transferable[] = [],
): Promise<WorkerOutboundMessage> {
  const worker = ensureWorker();
  return new Promise((resolve, reject) => {
    pendingWorkerRequests.set(msg.id, { resolve, reject });
    worker.postMessage(msg, transfer);
  });
}

async function readAssetBuffer(relPath: string): Promise<ArrayBuffer> {
  const buf = await invoke<ArrayBuffer>('read_translation_asset_cmd', { relPath });
  if (!buf || buf.byteLength === 0) {
    throw new Error(`本地离线翻译资产为空：${relPath}`);
  }
  return buf;
}

export const screenshotOcrApi = {
  async ocrRegion(
    sessionId: string,
    rect: LogicalRect,
    preferredLang?: string,
  ): Promise<OcrResult> {
    if (!isTauriRuntime()) {
      return {
        lines: [],
        fullText: '',
        detectedLang: 'en',
        engine: 'macos_vision',
      };
    }
    return invoke<OcrResult>('ocr_screenshot_region_cmd', {
      sessionId,
      rect,
      preferredLang: preferredLang ?? null,
    });
  },

  async copyText(text: string): Promise<void> {
    if (!text) return;
    if (isTauriRuntime()) {
      await invoke('copy_screenshot_text_cmd', { text });
      return;
    }
    await navigator.clipboard.writeText(text);
  },

  async getEngineInfo(forceRefresh = false): Promise<TranslationEngineInfo> {
    if (!isTauriRuntime()) {
      return { engine: 'local_bergamot', cacheDir: '', windowsOcrLanguages: [] };
    }
    if (!forceRefresh && cachedEngineInfo) return cachedEngineInfo;
    const info = await invoke<TranslationEngineInfo>('get_translation_engine_info_cmd');
    cachedEngineInfo = info;
    return info;
  },

  async listLangPacks(): Promise<TranslationLangPackStatus[]> {
    if (!isTauriRuntime()) return [];
    return invoke<TranslationLangPackStatus[]>('list_translation_lang_packs_cmd');
  },

  async requestMacosDownload(
    sourceLang: TranslationLangCode,
    targetLang: TranslationLangCode,
    dismissOverlay = false,
  ): Promise<MacosDownloadResult> {
    if (!isTauriRuntime()) return { ok: false, cancelled: false, error: 'Desktop runtime required' };
    return invoke<MacosDownloadResult>('request_macos_translation_download_cmd', {
      sourceLang,
      targetLang,
      dismissOverlay,
    });
  },

  async downloadLangPack(lang: TranslationLangCode): Promise<TranslationLangPackStatus> {
    return invoke<TranslationLangPackStatus>('download_translation_lang_pack_cmd', { lang });
  },

  async cancelDownload(lang: TranslationLangCode): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('cancel_translation_download_cmd', { lang });
  },

  /** 驱逐当前窗口内本地离线翻译工作线程已加载的模型缓存（跨窗删除语言包时同步调用） */
  async evictLocalTranslationCache(): Promise<void> {
    if (workerInstance) {
      const id = workerMsgSeq++;
      await sendWorkerMessage({ type: 'evict-all', id }).catch(() => {});
    }
  },

  async deleteLangPack(lang: TranslationLangCode): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('delete_translation_lang_pack_cmd', { lang });
    await this.evictLocalTranslationCache();
  },

  /** 监听其他窗口删除本地翻译语言包的广播，及时驱逐工作线程模型缓存 */
  async onLangPackChanged(cb: (lang: string) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen<string>('translate://pack-changed', (ev) => cb(ev.payload));
  },

  async openOsLanguageSettings(
    kind: 'macos_translation' | 'windows_language',
    dismissOverlay = false,
  ): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('open_os_language_settings_cmd', { kind, dismissOverlay });
  },

  async openTranslateCacheDir(): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('open_translate_cache_dir_cmd');
  },

  async onDownloadProgress(
    cb: (progress: TranslationDownloadProgress) => void,
  ): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen<TranslationDownloadProgress>('translate://download-progress', (ev) =>
      cb(ev.payload),
    );
  },

  /**
   * Unified offline translation entrypoint:
   * - macOS 15+: invokes native Apple `Translation` framework language packs.
   * - Windows & macOS < 15: checks local star-topology Bergamot packs & executes in Web Worker.
   */
  async translateBatch(
    sourceLang: TranslationLangCode,
    targetLang: TranslationLangCode,
    texts: string[],
  ): Promise<NativeTranslateResult> {
    if (texts.length === 0) {
      return { ok: true, translations: [], missingLangs: [] };
    }
    if (sourceLang === targetLang) {
      return { ok: true, translations: [...texts], missingLangs: [] };
    }
    if (!isTauriRuntime()) {
      return {
        ok: false,
        translations: [],
        missingLangs: [],
        error: '仅桌面端支持本地离线翻译',
      };
    }

    const info = await this.getEngineInfo();
    if (info.engine === 'macos_native') {
      return invoke<NativeTranslateResult>('translate_texts_native_cmd', {
        sourceLang,
        targetLang,
        texts,
      });
    }

    const routeRes = await invoke<LocalRouteCheckResult>('resolve_local_translation_route_cmd', {
      sourceLang,
      targetLang,
    });
    if (!routeRes.ok || !routeRes.route) {
      return {
        ok: false,
        translations: [],
        missingLangs: routeRes.missingLangs ?? [],
        error: routeRes.error,
      };
    }

    const transfer: Transferable[] = [];
    let wasmBuffer: ArrayBuffer | undefined;
    if (!workerWasmLoaded) {
      wasmBuffer = await readAssetBuffer(routeRes.route.wasmRelPath);
      transfer.push(wasmBuffer);
    }

    const steps: WorkerStepPayload[] = [];
    for (const s of routeRes.route.steps) {
      const directionKey = `${s.sourceLang}->${s.targetLang}`;
      if (workerLoadedDirections.has(directionKey)) {
        steps.push({
          directionKey,
          sourceLang: s.sourceLang,
          targetLang: s.targetLang,
          modelName: s.modelName,
        });
        continue;
      }

      const [modelBuffer, lexBuffer, vocabBuffer, srcVocabBuffer, trgVocabBuffer] =
        await Promise.all([
          readAssetBuffer(s.modelRelPath),
          s.lexRelPath ? readAssetBuffer(s.lexRelPath) : Promise.resolve(undefined),
          s.vocabRelPath ? readAssetBuffer(s.vocabRelPath) : Promise.resolve(undefined),
          s.srcVocabRelPath ? readAssetBuffer(s.srcVocabRelPath) : Promise.resolve(undefined),
          s.trgVocabRelPath ? readAssetBuffer(s.trgVocabRelPath) : Promise.resolve(undefined),
        ]);

      transfer.push(modelBuffer);
      if (lexBuffer) transfer.push(lexBuffer);
      if (vocabBuffer) transfer.push(vocabBuffer);
      if (srcVocabBuffer) transfer.push(srcVocabBuffer);
      if (trgVocabBuffer) transfer.push(trgVocabBuffer);

      steps.push({
        directionKey,
        sourceLang: s.sourceLang,
        targetLang: s.targetLang,
        modelName: s.modelName,
        modelBuffer,
        lexBuffer,
        vocabBuffer,
        srcVocabBuffer,
        trgVocabBuffer,
      });
    }

    const id = workerMsgSeq++;
    const reply = await sendWorkerMessage(
      {
        type: 'translate-batch',
        id,
        wasmBuffer,
        steps,
        texts,
      },
      transfer,
    );

    if (!reply.ok) {
      return {
        ok: false,
        translations: [],
        missingLangs: [],
        error: reply.error,
      };
    }
    return {
      ok: true,
      translations: reply.translations,
      missingLangs: [],
    };
  },
};
