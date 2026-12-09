/**
 * 有界 LRU 图片地址缓存：同时约束最大条目数（80 条）与估算内存上限（48 MB），
 * 淘汰 `blob:` 地址时自动调用 `URL.revokeObjectURL` 释放内存，并维护失败集合避免对坏图或缺失文件无限重试。
 */

interface CacheEntry {
  url: string;
  estimatedBytes: number;
}

const DEFAULT_MAX_ENTRIES = 80;
const DEFAULT_MAX_ESTIMATED_BYTES = 48 * 1024 * 1024;
const FALLBACK_BLOB_ESTIMATE_BYTES = 128 * 1024;

/** 估算 Data URL 或 Blob URL 的大致内存占用字节数 */
function estimateImageUrlBytes(url: string, explicitBytes?: number): number {
  if (typeof explicitBytes === 'number' && Number.isFinite(explicitBytes) && explicitBytes > 0) {
    return explicitBytes;
  }
  if (url.startsWith('data:')) {
    return Math.max(1024, Math.floor(url.length * 0.75));
  }
  return FALLBACK_BLOB_ESTIMATE_BYTES;
}

/** 若被淘汰的地址属于浏览器 `blob:` 对象地址，主动释放底层内存引用 */
function revokeIfBlobUrl(url: string): void {
  if (url.startsWith('blob:') && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // 忽略浏览器释放对象地址时的瞬时异常
    }
  }
}

class BoundedImageCache {
  private readonly maxEntries: number;
  private readonly maxEstimatedBytes: number;
  private readonly entries = new Map<string, CacheEntry>();
  private readonly failedKeys = new Set<string>();
  private totalEstimatedBytes = 0;

  constructor(
    maxEntries = DEFAULT_MAX_ENTRIES,
    maxEstimatedBytes = DEFAULT_MAX_ESTIMATED_BYTES,
  ) {
    this.maxEntries = maxEntries;
    this.maxEstimatedBytes = maxEstimatedBytes;
  }

  /** 读取缓存并刷新该条目的最近使用顺序 */
  get(key: string): string | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.url;
  }

  /** 写入缓存条目并按条目数与字节数双重上限淘汰最旧条目 */
  set(key: string, url: string, explicitBytes?: number): void {
    if (!key || !url) return;
    this.failedKeys.delete(key);

    const existing = this.entries.get(key);
    if (existing) {
      this.totalEstimatedBytes = Math.max(0, this.totalEstimatedBytes - existing.estimatedBytes);
      if (existing.url !== url) {
        revokeIfBlobUrl(existing.url);
      }
      this.entries.delete(key);
    }

    const estimatedBytes = estimateImageUrlBytes(url, explicitBytes);
    this.entries.set(key, { url, estimatedBytes });
    this.totalEstimatedBytes += estimatedBytes;

    while (
      this.entries.size > this.maxEntries ||
      (this.entries.size > 1 && this.totalEstimatedBytes > this.maxEstimatedBytes)
    ) {
      const oldestKey = this.entries.keys().next().value;
      if (!oldestKey) break;
      const oldest = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (oldest) {
        this.totalEstimatedBytes = Math.max(0, this.totalEstimatedBytes - oldest.estimatedBytes);
        revokeIfBlobUrl(oldest.url);
      }
    }
  }

  /** 判断某路径是否已记录为加载失败，防止重复触发无效跨进程读取 */
  hasFailed(key: string): boolean {
    return this.failedKeys.has(key);
  }

  /** 登记某路径加载失败 */
  markFailed(key: string): void {
    if (!key) return;
    this.failedKeys.add(key);
  }

  /** 清空失败标记集合（通常在外部文件变更或用户切换文档后调用） */
  clearFailed(): void {
    this.failedKeys.clear();
  }

  /** 彻底清空工作区图片缓存与失败集合（切换数据目录、切换模式、克隆或恢复快照时调用） */
  clear(): void {
    for (const entry of this.entries.values()) {
      revokeIfBlobUrl(entry.url);
    }
    this.entries.clear();
    this.failedKeys.clear();
    this.totalEstimatedBytes = 0;
  }
}

/** 桌面端附件与知识库共用的有界图片缓存单例 */
export const workspaceImageCache = new BoundedImageCache();

/** 清空工作区图片缓存（切目录/切存储模式/克隆/恢复快照时调用） */
export function clearWorkspaceImageCache(): void {
  workspaceImageCache.clear();
}

/** 清空坏图失败标记集合（收到外部磁盘变更时允许重新尝试读取） */
export function clearWorkspaceImageFailedKeys(): void {
  workspaceImageCache.clearFailed();
}
