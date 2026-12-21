import type {
  AccentColor,
  Attachment,
  Lang,
  Meta,
  Note,
  Priority,
  Project,
  ProjectColor,
  Task,
  TaskStatus,
  ThemeMode,
} from '@/domain/types';
import type { DocEntry, DocFileContent, DocSearchHit } from '@/domain/docs';
import { compressImageBeforeUpload } from './imageCompress';

export type MobileShardKey = 'tasks' | 'projects' | 'notes' | 'meta' | 'docsTree' | 'prefs';

export interface MobileShardPayload<T = unknown> {
  shard: MobileShardKey;
  data: T;
  serverTime: number;
}

/** 移动端单张图片上传体积上限（15 MB，与后端 `MAX_IMAGE_UPLOAD_BYTES` 保持一致） */
export const MAX_MOBILE_UPLOAD_BYTES = 15 * 1024 * 1024;

/** 当前移动端标签页实例唯一标识，用于随写请求回传给服务端并在 SSE 广播中跳过自写回环 */
export const MOBILE_TAB_CLIENT_ID: string =
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export interface MobileBootstrapPayload {
  prefs: {
    lang: Lang;
    uiAccent: AccentColor;
    uiSkin?: import('@/domain/types').PoeticSkinId;
    theme: ThemeMode;
  };
  meta: Meta;
  tasks: Task[];
  projects: Project[];
  notes: Note[];
  docsTree: DocEntry[];
  serverTime: number;
}

export class MobileApiError extends Error {
  status: number;
  code?: string;
  data?: unknown;

  constructor(status: number, message: string, data?: unknown, code?: string) {
    super(message);
    this.status = status;
    this.data = data;
    this.code = code;
  }
}

/** 将移动端接口异常与结构化错误码映射为当前界面语言的可读双语提示 */
export function formatMobileApiError(err: unknown, lang: Lang): string {
  const zh = lang !== 'en';
  if (err instanceof MobileApiError) {
    if (err.status === 413 || err.code === 'upload_too_large') {
      return zh ? '图片体积超过 15 MB 上限，请选择更小的图片' : 'Image exceeds the 15 MB limit. Please choose a smaller photo.';
    }
    switch (err.code) {
      case 'pair_invalid':
        return zh
          ? '配对码无效，请重新扫描桌面端二维码。'
          : 'Invalid pairing code. Please scan the desktop QR code again.';
      case 'pair_consumed':
        return zh
          ? '配对码已被使用，请在电脑端点击「刷新二维码」后重扫。'
          : 'This pairing code has already been used. Refresh the QR code on desktop and scan again.';
      case 'pair_expired':
        return zh
          ? '配对码已过期，请在电脑端刷新二维码后重扫。'
          : 'Pairing code expired. Refresh the QR code on desktop and scan again.';
      case 'pair_mismatch':
        return zh
          ? '配对码不匹配，请重新扫描桌面端二维码。'
          : 'Pairing code mismatch. Please scan a fresh QR code from desktop.';
      case 'unauthorized':
        return zh
          ? '会话已失效或已被电脑端断开，请重新扫描桌面端二维码。'
          : 'Session expired or revoked on desktop. Please scan a fresh QR code.';
      case 'upload_empty':
        return zh ? '未收到有效的图片文件' : 'No valid image file received.';
      case 'upload_svg_blocked':
        return zh
          ? '出于安全限制，移动端不支持上传 SVG 矢量图'
          : 'SVG uploads are blocked on mobile for security reasons.';
      case 'upload_unsupported_type':
        return zh
          ? '仅支持上传常见位图（PNG / JPG / WEBP / GIF / HEIC / HEIF / AVIF / BMP）'
          : 'Unsupported image format. Use PNG, JPG, WEBP, GIF, HEIC, HEIF, AVIF, or BMP.';
      case 'network_error':
        return zh ? '网络连接失败，请检查网络或桌面端状态' : 'Network error. Check connection and desktop app status.';
      default:
        break;
    }
    if (err.message) return err.message;
  }
  return err instanceof Error ? err.message : String(err);
}

async function requestJson<T>(
  url: string,
  init: RequestInit = {},
  includeCsrf = false,
): Promise<T> {
  const headers = new Headers(init.headers);
  if (includeCsrf) {
    headers.set('X-Anchor-Client', 'mobile');
    headers.set('X-Anchor-Client-Id', MOBILE_TAB_CLIENT_ID);
  }
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const resp = await fetch(url, {
    ...init,
    headers,
    credentials: 'same-origin',
  });
  let payload: unknown = null;
  const ct = resp.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    try {
      payload = await resp.json();
    } catch {
      payload = null;
    }
  }
  if (!resp.ok) {
    let msg = `HTTP ${resp.status}`;
    let code: string | undefined;
    if (payload && typeof payload === 'object') {
      const rec = payload as Record<string, unknown>;
      if (typeof rec.code === 'string' && rec.code) {
        code = rec.code;
      }
      if (typeof rec.message === 'string' && rec.message) {
        msg = rec.message;
      } else if (typeof rec.error === 'string' && rec.error) {
        msg = rec.error;
      }
    }
    throw new MobileApiError(resp.status, msg, payload, code);
  }
  return payload as T;
}

const DEVICE_KEY_STORAGE = 'anchor_mobile_device_key_v1';

function getOrCreateDeviceKey(): string | undefined {
  try {
    let key = localStorage.getItem(DEVICE_KEY_STORAGE);
    if (!key) {
      key =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
      localStorage.setItem(DEVICE_KEY_STORAGE, key);
    }
    return key;
  } catch {
    return undefined;
  }
}

export const mobileApi = {
  pair(token: string, deviceName?: string) {
    return requestJson<{ ok: boolean; sessionId: string; deviceName: string }>(
      '/api/auth/pair',
      {
        method: 'POST',
        body: JSON.stringify({ token, deviceName, deviceKey: getOrCreateDeviceKey() }),
      },
      false,
    );
  },

  checkSession() {
    return requestJson<{
      authenticated: boolean;
      sessionId?: string;
      deviceName?: string;
      prefs?: MobileBootstrapPayload['prefs'];
    }>('/api/auth/session');
  },

  logout() {
    return requestJson<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }, true);
  },

  bootstrap() {
    return requestJson<MobileBootstrapPayload>('/api/bootstrap');
  },

  /** 按需增量拉取单个数据分片（避免 SSE 广播后全量重拉工作区） */
  getShard<T = unknown>(shard: MobileShardKey) {
    return requestJson<MobileShardPayload<T>>(`/api/shard/${encodeURIComponent(shard)}`);
  },

  // Tasks
  createTask(payload: {
    title?: string;
    note?: string;
    prio?: Priority;
    status?: TaskStatus;
    due?: string;
    startDate?: string;
    startTime?: string;
    endTime?: string;
    projectId?: string;
    attachments?: Attachment[];
  }) {
    return requestJson<Task>(
      '/api/tasks',
      { method: 'POST', body: JSON.stringify(payload) },
      true,
    );
  },

  updateTask(
    id: string,
    patch: Partial<{
      title: string;
      note: string;
      prio: Priority;
      status: TaskStatus;
      done: boolean;
      due: string;
      startDate: string;
      startTime: string;
      endTime: string;
      projectId: string;
      attachments: Attachment[];
    }>,
  ) {
    return requestJson<Task>(
      `/api/tasks/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(patch) },
      true,
    );
  },

  deleteTask(id: string) {
    return requestJson<Task>(
      `/api/tasks/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
      true,
    );
  },

  // Projects
  createProject(payload: { name: string; color?: ProjectColor }) {
    return requestJson<Project>(
      '/api/projects',
      { method: 'POST', body: JSON.stringify(payload) },
      true,
    );
  },

  updateProject(id: string, patch: Partial<{ name: string; color: ProjectColor }>) {
    return requestJson<Project>(
      `/api/projects/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(patch) },
      true,
    );
  },

  deleteProject(id: string) {
    return requestJson<Project>(
      `/api/projects/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
      true,
    );
  },

  // Notes
  createNote(payload: { text: string; tags?: string[]; attachments?: Attachment[] }) {
    return requestJson<Note>(
      '/api/notes',
      { method: 'POST', body: JSON.stringify(payload) },
      true,
    );
  },

  updateNote(
    id: string,
    patch: Partial<{ text: string; tags: string[]; attachments: Attachment[] }>,
  ) {
    return requestJson<Note>(
      `/api/notes/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(patch) },
      true,
    );
  },

  deleteNote(id: string) {
    return requestJson<Note>(
      `/api/notes/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
      true,
    );
  },

  // Knowledge Base Docs
  listDocsTree() {
    return requestJson<DocEntry[]>('/api/docs/tree');
  },

  searchDocs(q: string) {
    return requestJson<DocSearchHit[]>(`/api/docs/search?q=${encodeURIComponent(q)}`);
  },

  readDocFile(relPath: string) {
    return requestJson<DocFileContent>(`/api/docs/file?path=${encodeURIComponent(relPath)}`);
  },

  writeDocFile(payload: {
    relPath: string;
    content: string;
    expectedUpdatedAt?: number;
    force?: boolean;
    createOnly?: boolean;
  }) {
    return requestJson<DocFileContent>(
      '/api/docs/file',
      { method: 'PUT', body: JSON.stringify(payload) },
      true,
    );
  },

  createDocFolder(relPath: string) {
    return requestJson<DocEntry>(
      '/api/docs/folder',
      { method: 'POST', body: JSON.stringify({ relPath }) },
      true,
    );
  },

  renameDocEntry(oldRelPath: string, newRelPath: string) {
    return requestJson<{ relPath: string }>(
      '/api/docs/rename',
      { method: 'POST', body: JSON.stringify({ oldRelPath, newRelPath }) },
      true,
    );
  },

  deleteDocEntry(relPath: string) {
    return requestJson<{ ok: boolean }>(
      `/api/docs/entry?path=${encodeURIComponent(relPath)}`,
      { method: 'DELETE' },
      true,
    );
  },

  // 图片附件上传（预检格式与 15 MB 上限、静态大图自动等比压缩，并经 XHR 实时上报上传进度）
  async uploadImage(
    file: File,
    options?: { onProgress?: (percent: number) => void },
  ): Promise<Attachment> {
    const rawName = (file.name || '').toLowerCase();
    const rawMime = (file.type || '').toLowerCase();
    if (rawName.endsWith('.svg') || rawMime.includes('svg')) {
      throw new MobileApiError(400, 'SVG uploads are not supported', null, 'upload_svg_blocked');
    }

    const prepared = await compressImageBeforeUpload(file);
    if (prepared.size > MAX_MOBILE_UPLOAD_BYTES) {
      throw new MobileApiError(
        413,
        'Image exceeds 15 MB limit',
        null,
        'upload_too_large',
      );
    }

    const fd = new FormData();
    fd.append('file', prepared, prepared.name || 'photo.jpg');

    return new Promise<Attachment>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/attachments/upload');
      xhr.withCredentials = true;
      xhr.setRequestHeader('X-Anchor-Client', 'mobile');
      xhr.setRequestHeader('X-Anchor-Client-Id', MOBILE_TAB_CLIENT_ID);

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && ev.total > 0) {
          const pct = Math.min(99, Math.max(1, Math.round((ev.loaded / ev.total) * 100)));
          options?.onProgress?.(pct);
        }
      };

      xhr.onerror = () => {
        reject(new MobileApiError(0, 'Network error', null, 'network_error'));
      };

      xhr.onabort = () => {
        reject(new MobileApiError(0, 'Upload aborted', null, 'network_error'));
      };

      xhr.onload = () => {
        let payload: unknown = null;
        try {
          if (xhr.responseText) {
            payload = JSON.parse(xhr.responseText);
          }
        } catch {
          payload = null;
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          options?.onProgress?.(100);
          resolve(payload as Attachment);
          return;
        }
        let msg = `HTTP ${xhr.status}`;
        let code: string | undefined;
        if (payload && typeof payload === 'object') {
          const rec = payload as Record<string, unknown>;
          if (typeof rec.code === 'string' && rec.code) code = rec.code;
          if (typeof rec.message === 'string' && rec.message) msg = rec.message;
          else if (typeof rec.error === 'string' && rec.error) msg = rec.error;
        }
        if (xhr.status === 413 && !code) {
          code = 'upload_too_large';
        }
        reject(new MobileApiError(xhr.status, msg, payload, code));
      };

      xhr.send(fd);
    });
  },
};
