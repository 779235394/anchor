import bergamotGlueRaw from './vendor/bergamot-translator.js?raw';

interface BergamotAlignedMemory {
  size(): number;
  getByteArrayView(): Uint8Array;
  delete(): void;
}

interface BergamotAlignedMemoryList {
  push_back(mem: BergamotAlignedMemory): void;
  delete(): void;
}

interface BergamotVectorString {
  push_back(s: string): void;
  size(): number;
  delete(): void;
}

interface BergamotVectorResponseOptions {
  push_back(opt: { qualityScores: boolean; alignment: boolean; html: boolean }): void;
  delete(): void;
}

interface BergamotResponse {
  getTranslatedText(): string;
  delete?(): void;
}

interface BergamotVectorResponse {
  size(): number;
  get(index: number): BergamotResponse;
  delete(): void;
}

interface BergamotTranslationModel {
  delete(): void;
}

interface BergamotBlockingService {
  translate(
    model: BergamotTranslationModel,
    messages: BergamotVectorString,
    options: BergamotVectorResponseOptions,
  ): BergamotVectorResponse;
  translateViaPivoting(
    srcToPivot: BergamotTranslationModel,
    pivotToTgt: BergamotTranslationModel,
    messages: BergamotVectorString,
    options: BergamotVectorResponseOptions,
  ): BergamotVectorResponse;
  delete(): void;
}

interface BergamotModule {
  AlignedMemory: new (byteSize: number, alignment: number) => BergamotAlignedMemory;
  AlignedMemoryList: new () => BergamotAlignedMemoryList;
  TranslationModel: new (
    sourceLanguage: string,
    targetLanguage: string,
    config: string,
    model: BergamotAlignedMemory,
    shortlist: BergamotAlignedMemory | null,
    vocabs: BergamotAlignedMemoryList,
    qualityModel: BergamotAlignedMemory | null,
  ) => BergamotTranslationModel;
  BlockingService: new (opts: { cacheSize: number }) => BergamotBlockingService;
  VectorString: new () => BergamotVectorString;
  VectorResponseOptions: new () => BergamotVectorResponseOptions;
}

type LoadBergamotFn = (opts: {
  INITIAL_MEMORY: number;
  wasmBinary: ArrayBuffer;
  print?: (...args: unknown[]) => void;
  printErr?: (...args: unknown[]) => void;
  onAbort: () => void;
  onRuntimeInitialized: () => void;
}) => BergamotModule;

export interface WorkerStepPayload {
  directionKey: string;
  sourceLang: string;
  targetLang: string;
  modelName: string;
  modelBuffer?: ArrayBuffer;
  lexBuffer?: ArrayBuffer;
  vocabBuffer?: ArrayBuffer;
  srcVocabBuffer?: ArrayBuffer;
  trgVocabBuffer?: ArrayBuffer;
}

export type WorkerInboundMessage =
  | {
      type: 'translate-batch';
      id: number;
      wasmBuffer?: ArrayBuffer;
      steps: WorkerStepPayload[];
      texts: string[];
    }
  | {
      type: 'evict-all';
      id: number;
    };

export type WorkerOutboundMessage =
  | {
      type: 'result';
      id: number;
      ok: true;
      translations: string[];
      loadedDirections: string[];
      wasmLoaded: boolean;
    }
  | {
      type: 'result';
      id: number;
      ok: false;
      error: string;
      loadedDirections: string[];
      wasmLoaded: boolean;
    };

const ALIGNMENTS = {
  model: 256,
  lex: 64,
  vocab: 64,
  srcvocab: 64,
  trgvocab: 64,
} as const;

const WHITESPACE_RE = /^(\s*)(.*?)(\s*)$/s;
const MAX_CACHED_DIRECTIONS = 4;

let loadBergamotFn: LoadBergamotFn | null = null;
let bergamotInstance: BergamotModule | null = null;
let blockingService: BergamotBlockingService | null = null;

interface CachedDirectionEntry {
  model: BergamotTranslationModel;
  ownedBuffers: BergamotAlignedMemory[];
  vocabList: BergamotAlignedMemoryList;
  lastUsed: number;
}

const modelCache = new Map<string, CachedDirectionEntry>();

function getLoadBergamot(): LoadBergamotFn {
  if (!loadBergamotFn) {
    loadBergamotFn = new Function(
      `"use strict";\n${bergamotGlueRaw}\nreturn loadBergamot;`,
    )() as LoadBergamotFn;
  }
  return loadBergamotFn;
}

function initializeBergamot(wasmBinary: ArrayBuffer): Promise<BergamotModule> {
  return new Promise((resolve, reject) => {
    const loadBergamot = getLoadBergamot();
    let moduleRef: BergamotModule | null = null;
    moduleRef = loadBergamot({
      INITIAL_MEMORY: 41_943_040,
      wasmBinary,
      print: () => {},
      printErr: () => {},
      onAbort: () => reject(new Error('Bergamot WASM 运行时初始化中止')),
      onRuntimeInitialized: () => {
        Promise.resolve().then(() => {
          if (moduleRef) resolve(moduleRef);
          else reject(new Error('Bergamot WASM 模块未就绪'));
        });
      },
    });
  });
}

function generateMarianConfig(modelName: string): string {
  const indent = '            ';
  const cfg: Record<string, string> = {
    'beam-size': '1',
    normalize: '1.0',
    'word-penalty': '0',
    'max-length-break': '128',
    'mini-batch-words': '1024',
    workspace: '128',
    'max-length-factor': '2.0',
    'skip-cost': 'true',
    'cpu-threads': '0',
    quiet: 'true',
    'quiet-translation': 'true',
    'gemm-precision': modelName.endsWith('intgemm8.bin')
      ? 'int8shiftAll'
      : 'int8shiftAlphaAll',
    alignment: 'soft',
  };
  let out = '\n';
  for (const [k, v] of Object.entries(cfg)) {
    out += `${indent}${k}: ${v}\n`;
  }
  return out + indent;
}

function allocateAligned(
  bergamot: BergamotModule,
  buf: ArrayBuffer,
  alignment: number,
): BergamotAlignedMemory {
  const mem = new bergamot.AlignedMemory(buf.byteLength, alignment);
  mem.getByteArrayView().set(new Uint8Array(buf));
  return mem;
}

function freeEntry(entry: CachedDirectionEntry) {
  try {
    entry.model.delete();
  } catch {
    // ignore
  }
  try {
    entry.vocabList.delete();
  } catch {
    // ignore
  }
  for (const mem of entry.ownedBuffers) {
    try {
      mem.delete();
    } catch {
      // ignore
    }
  }
}

function evictOldestIfNeeded(keepKeys: Set<string>) {
  while (modelCache.size >= MAX_CACHED_DIRECTIONS) {
    let oldestKey: string | null = null;
    let oldestTs = Number.POSITIVE_INFINITY;
    for (const [key, entry] of modelCache.entries()) {
      if (keepKeys.has(key)) continue;
      if (entry.lastUsed < oldestTs) {
        oldestTs = entry.lastUsed;
        oldestKey = key;
      }
    }
    if (!oldestKey) break;
    const evicted = modelCache.get(oldestKey);
    if (evicted) freeEntry(evicted);
    modelCache.delete(oldestKey);
  }
}

function ensureDirectionLoaded(
  bergamot: BergamotModule,
  step: WorkerStepPayload,
  keepKeys: Set<string>,
): BergamotTranslationModel {
  const cached = modelCache.get(step.directionKey);
  if (cached) {
    cached.lastUsed = Date.now();
    return cached.model;
  }

  if (!step.modelBuffer) {
    throw new Error(`缺少方向 ${step.directionKey} 的模型权重数据`);
  }

  evictOldestIfNeeded(keepKeys);

  const ownedBuffers: BergamotAlignedMemory[] = [];
  const modelMem = allocateAligned(bergamot, step.modelBuffer, ALIGNMENTS.model);
  ownedBuffers.push(modelMem);

  let lexMem: BergamotAlignedMemory | null = null;
  if (step.lexBuffer) {
    lexMem = allocateAligned(bergamot, step.lexBuffer, ALIGNMENTS.lex);
    ownedBuffers.push(lexMem);
  }

  const vocabList = new bergamot.AlignedMemoryList();
  if (step.vocabBuffer) {
    const vMem = allocateAligned(bergamot, step.vocabBuffer, ALIGNMENTS.vocab);
    ownedBuffers.push(vMem);
    vocabList.push_back(vMem);
  } else if (step.srcVocabBuffer && step.trgVocabBuffer) {
    const sMem = allocateAligned(bergamot, step.srcVocabBuffer, ALIGNMENTS.srcvocab);
    const tMem = allocateAligned(bergamot, step.trgVocabBuffer, ALIGNMENTS.trgvocab);
    ownedBuffers.push(sMem, tMem);
    vocabList.push_back(sMem);
    vocabList.push_back(tMem);
  } else {
    freeEntry({ model: null as never, ownedBuffers, vocabList, lastUsed: 0 });
    throw new Error(`方向 ${step.directionKey} 缺少词表文件`);
  }

  const config = generateMarianConfig(step.modelName);
  const model = new bergamot.TranslationModel(
    step.sourceLang,
    step.targetLang,
    config,
    modelMem,
    lexMem,
    vocabList,
    null,
  );

  modelCache.set(step.directionKey, {
    model,
    ownedBuffers,
    vocabList,
    lastUsed: Date.now(),
  });
  return model;
}

function translateSingle(
  bergamot: BergamotModule,
  service: BergamotBlockingService,
  models: BergamotTranslationModel[],
  rawText: string,
): string {
  const m = WHITESPACE_RE.exec(rawText);
  const wsBefore = m ? m[1] : '';
  const body = (m ? m[2] : rawText).replaceAll('\u00AD', '');
  const wsAfter = m ? m[3] : '';
  if (!body) return rawText;

  const messages = new bergamot.VectorString();
  const options = new bergamot.VectorResponseOptions();
  let responses: BergamotVectorResponse | null = null;
  try {
    messages.push_back(body);
    options.push_back({ qualityScores: false, alignment: true, html: false });

    if (models.length === 1) {
      responses = service.translate(models[0], messages, options);
    } else if (models.length === 2) {
      responses = service.translateViaPivoting(models[0], models[1], messages, options);
    } else {
      throw new Error('不支持超过两跳的本地翻译路由');
    }

    const translated = responses.size() > 0 ? responses.get(0).getTranslatedText() : body;
    return wsBefore + translated + wsAfter;
  } finally {
    try {
      messages.delete();
    } catch {
      // ignore
    }
    try {
      options.delete();
    } catch {
      // ignore
    }
    try {
      responses?.delete();
    } catch {
      // ignore
    }
  }
}

self.addEventListener('message', async (ev: MessageEvent<WorkerInboundMessage>) => {
  const msg = ev.data;
  if (msg.type === 'evict-all') {
    for (const entry of modelCache.values()) {
      freeEntry(entry);
    }
    modelCache.clear();
    const reply: WorkerOutboundMessage = {
      type: 'result',
      id: msg.id,
      ok: true,
      translations: [],
      loadedDirections: [],
      wasmLoaded: bergamotInstance !== null,
    };
    self.postMessage(reply);
    return;
  }

  try {
    if (!bergamotInstance) {
      if (!msg.wasmBuffer) {
        throw new Error('本地 Bergamot WASM 运行时尚未加载');
      }
      bergamotInstance = await initializeBergamot(msg.wasmBuffer);
      blockingService = new bergamotInstance.BlockingService({ cacheSize: 0 });
    }
    const bergamot = bergamotInstance;
    const service = blockingService!;
    const keepKeys = new Set(msg.steps.map((s) => s.directionKey));
    const models = msg.steps.map((step) => ensureDirectionLoaded(bergamot, step, keepKeys));

    const translations = msg.texts.map((t) => translateSingle(bergamot, service, models, t));
    const reply: WorkerOutboundMessage = {
      type: 'result',
      id: msg.id,
      ok: true,
      translations,
      loadedDirections: Array.from(modelCache.keys()),
      wasmLoaded: true,
    };
    self.postMessage(reply);
  } catch (err) {
    const reply: WorkerOutboundMessage = {
      type: 'result',
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      loadedDirections: Array.from(modelCache.keys()),
      wasmLoaded: bergamotInstance !== null,
    };
    self.postMessage(reply);
  }
});
