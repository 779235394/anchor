import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeftRight, ChevronDown, Columns2, Eye, FileText, Link2, Pencil, X } from 'lucide-react';
import { DocMarkdownEditor, type DocMarkdownEditorHandle } from '@/components/DocMarkdownEditor';
import { DocMarkdownViewer } from '@/components/DocMarkdownViewer';
import { SecondaryDocPicker } from './SecondaryDocPicker';
import type { DocEditorMediaActions } from './docExtensions';
import {
  extractToc,
  extractWorkspaceAttachmentRelPath,
  getBaseName,
  getParentRelPath,
  isPdfDocPath,
  matchHeadingByAnchor,
  stripDocExtension,
  type DocEntry,
  type DocOrderMap,
  type DocSortBy,
} from '@/domain/docs';

const LazyDocPdfViewer = lazy(() => import('@/components/DocPdfViewer'));
import { parseMarkdownImageTarget, toggleMarkdownTaskItem } from '@/domain/markdown';
import {
  buildExternalAssetCacheKey,
  buildRootDisplayNameMap,
  classifyDocAssetRef,
  getDocRootId,
  parseVirtualDocPath,
} from '@/domain/docRoots';
import { workspaceImageCache } from '@/services/boundedImageCache';
import { isTauriRuntime, storageApi } from '@/services/storage';
import { isImeComposing } from '@/hooks/useDialogA11y';
import { registerBeforeFlushHook, useWorkbenchStore } from '@/store/workbenchStore';

export interface SecondaryPaneScrollHandle {
  getScrollRatio: () => number;
  setScrollRatio: (ratio: number) => void;
}

interface SecondaryDocPaneProps {
  /** 当前对照文档路径；为空字符串 `''` 时表示面板已打开但处于待选文档态 */
  docRelPath: string;
  /** 左侧主文档路径；当左右打开同一篇文档时副面板强制保持只读对照，杜绝同篇并发互覆 */
  primaryDocPath?: string | null;
  /** 外部刷新信号（主文档保存同篇或后端重写链接时递增） */
  refreshSignal?: number;
  /** 三栏并存时启用紧凑左右内边距以释放正文有效阅读宽度 */
  compactPadding?: boolean;
  docEntries: DocEntry[];
  sortBy: DocSortBy;
  docOrder: DocOrderMap;
  openTabs: string[];
  pinnedDocs: string[];
  /** 本次会话最近关闭过的对照文档路径，用于待选面板顶部一键继续对照 */
  lastClosedSecondaryPath?: string | null;
  lang: 'zh' | 'en';
  onSelectDoc: (relPath: string) => void;
  /** 将当前对照文档与左侧主文档安全互换位置 */
  onSwapWithPrimary?: () => void | Promise<void>;
  onNavigateDocLink: (href: string, baseDocRelPath: string) => void;
  onLocalizeExternalImage?: DocEditorMediaActions['onLocalizeExternalImage'];
  onOcrImage?: DocEditorMediaActions['onOcrImage'];
  /** 对照栏是否已开启与主文档同步滚动 */
  syncScrollEnabled?: boolean;
  /** 切换与主文档同步滚动回调 */
  onToggleSyncScroll?: () => void;
  /** 对照栏自身滚动时向父级汇报比例（0 ~ 1），驱动主文档联动滚动 */
  onScrollRatioChange?: (ratio: number) => void;
  /** 向父级暴露对照栏滚动控制句柄 */
  scrollControlRef?: MutableRefObject<SecondaryPaneScrollHandle | null>;
  onClose: () => void;
}

/** 双文档左右并排对照阅读与编辑面板（支持待选空面板与顶部切换浮层，带路径归属守卫杜绝左右串写） */
export function SecondaryDocPane({
  docRelPath,
  primaryDocPath,
  refreshSignal = 0,
  compactPadding = false,
  docEntries,
  sortBy,
  docOrder,
  openTabs,
  pinnedDocs,
  lastClosedSecondaryPath,
  lang,
  onSelectDoc,
  onSwapWithPrimary,
  onNavigateDocLink,
  onLocalizeExternalImage,
  onOcrImage,
  syncScrollEnabled = false,
  onToggleSyncScroll,
  onScrollRatioChange,
  scrollControlRef,
  onClose,
}: SecondaryDocPaneProps) {
  const zh = lang !== 'en';
  const pushToast = useWorkbenchStore((s) => s.pushToast);
  const dataDir = useWorkbenchStore((s) => s.config.dataDir);
  const storageMode = useWorkbenchStore((s) => s.config.storageMode);

  const [content, setContent] = useState('');
  const [diskContent, setDiskContent] = useState('');
  /** 标识当前内存正文归属的文档路径，防止切换文档异步读盘期间发生跨文件覆盖 */
  const [loadedPath, setLoadedPath] = useState<string | null>(null);
  /** 副文档读取失败提示（如非 UTF-8 编码或文件不可访问，期间强制只读禁写） */
  const [readError, setReadError] = useState<string | null>(null);
  const [mode, setMode] = useState<'view' | 'edit'>('view');
  const [imageDataMap, setImageDataMap] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerCoords, setPickerCoords] = useState<{ top: number; left: number; width: number } | null>(
    null,
  );

  const isPickingMode = !docRelPath;
  const isSameAsPrimary = Boolean(docRelPath && primaryDocPath && primaryDocPath === docRelPath);

  const editorRef = useRef<DocMarkdownEditorHandle | null>(null);
  const viewerScrollRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollRatioRef = useRef<number | null>(null);
  const pendingFocusEditorRef = useRef(false);
  const onScrollRatioChangeRef = useRef(onScrollRatioChange);
  onScrollRatioChangeRef.current = onScrollRatioChange;

  /** 采集对照栏当前视图滚动比例（0 ~ 1），供阅读/编辑切换后无缝恢复位置 */
  const captureSecondaryScrollRatio = (): number => {
    if (mode === 'edit' && !isSameAsPrimary && editorRef.current) {
      return editorRef.current.getScrollRatio();
    }
    const el = viewerScrollRef.current;
    if (!el) return 0;
    const max = Math.max(1, el.scrollHeight - el.clientHeight);
    return Math.min(1, Math.max(0, el.scrollTop / max));
  };

  // 对照栏阅读/编辑切换完成后恢复滚动比例并按需自动聚焦编辑器
  useEffect(() => {
    if (pendingScrollRatioRef.current === null && !pendingFocusEditorRef.current) return;
    if (loadedPath !== docRelPath) return;
    const ratio = pendingScrollRatioRef.current;
    const shouldFocus = pendingFocusEditorRef.current;
    pendingScrollRatioRef.current = null;
    pendingFocusEditorRef.current = false;
    let raf2: number | null = null;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        if (mode === 'edit' && !isSameAsPrimary) {
          if (ratio !== null) editorRef.current?.setScrollRatio(ratio);
          if (shouldFocus) editorRef.current?.focus();
        } else if (ratio !== null && viewerScrollRef.current) {
          const el = viewerScrollRef.current;
          const max = Math.max(0, el.scrollHeight - el.clientHeight);
          el.scrollTop = Math.round(max * Math.max(0, Math.min(1, ratio)));
        }
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      if (raf2 !== null) cancelAnimationFrame(raf2);
    };
  }, [docRelPath, isSameAsPrimary, loadedPath, mode]);

  // 向父级暴露统一滚动读写句柄（自动适配阅读态与编辑态容器）
  useEffect(() => {
    if (!scrollControlRef) return;
    scrollControlRef.current = {
      getScrollRatio: () => {
        if (mode === 'edit' && !isSameAsPrimary && editorRef.current) {
          return editorRef.current.getScrollRatio();
        }
        const el = viewerScrollRef.current;
        if (!el) return 0;
        const max = Math.max(1, el.scrollHeight - el.clientHeight);
        return Math.min(1, Math.max(0, el.scrollTop / max));
      },
      setScrollRatio: (ratio: number) => {
        const clamped = Math.max(0, Math.min(1, ratio));
        if (mode === 'edit' && !isSameAsPrimary && editorRef.current) {
          editorRef.current.setScrollRatio(clamped);
          return;
        }
        const el = viewerScrollRef.current;
        if (!el) return;
        const max = Math.max(0, el.scrollHeight - el.clientHeight);
        el.scrollTop = Math.round(max * clamped);
      },
    };
    return () => {
      if (scrollControlRef) scrollControlRef.current = null;
    };
  }, [isSameAsPrimary, mode, scrollControlRef]);
  const pickerTriggerRef = useRef<HTMLButtonElement | null>(null);
  const pickerPopoverRef = useRef<HTMLDivElement | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pathRef = useRef(docRelPath);
  const loadedPathRef = useRef<string | null>(loadedPath);
  const contentRef = useRef(content);
  const diskRef = useRef(diskContent);
  const isSameAsPrimaryRef = useRef(isSameAsPrimary);
  const lastRefreshSignalRef = useRef(refreshSignal);
  pathRef.current = docRelPath;
  loadedPathRef.current = loadedPath;
  contentRef.current = content;
  diskRef.current = diskContent;
  isSameAsPrimaryRef.current = isSameAsPrimary;

  // 若副文档与主文档重合，立刻取消挂起写盘与编辑草稿并退回只读对照态防同篇双写冲突
  useEffect(() => {
    if (isSameAsPrimary) {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      editorRef.current?.discardPending();
      if (mode === 'edit') {
        setMode('view');
      }
    }
  }, [isSameAsPrimary, mode]);

  /** 将指定副文档挂起改动安全刷盘（严格核验正文归属路径与同篇只读锁，杜绝切换竞态串写） */
  const flushSecondary = useCallback(
    async (targetPath?: string, targetMd?: string) => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const p = targetPath ?? loadedPathRef.current;
      if (!p) return;
      if (isSameAsPrimaryRef.current && p === pathRef.current) {
        return;
      }
      if (targetMd === undefined && loadedPathRef.current !== p) {
        return;
      }
      const md = targetMd ?? editorRef.current?.flush() ?? contentRef.current;
      if (md === diskRef.current) return;
      setSaving(true);
      try {
        const saved = await storageApi.writeDocFile(p, md);
        if (loadedPathRef.current === p) {
          setDiskContent(saved.content);
        }
      } catch (err) {
        pushToast(err instanceof Error ? err.message : String(err), 'err');
      } finally {
        setSaving(false);
      }
    },
    [pushToast],
  );

  // 注册全局刷盘钩子，确保窗口关闭、切库或离开页面前副面板未保存改动先落盘
  useEffect(() => {
    const unregister = registerBeforeFlushHook('knowledge-secondary-doc', () => flushSecondary());
    return () => {
      unregister();
    };
  }, [flushSecondary]);

  // 响应主文档同篇保存或重命名链接重写通知，无本地脏稿时静默热刷新副面板正文
  useEffect(() => {
    if (refreshSignal === lastRefreshSignalRef.current) return;
    lastRefreshSignalRef.current = refreshSignal;
    if (!docRelPath || loadedPathRef.current !== docRelPath || isPdfDocPath(docRelPath)) return;
    const hasPendingEdit =
      !isSameAsPrimaryRef.current &&
      (saveTimerRef.current !== null || (editorRef.current?.isDirty() ?? false));
    if (hasPendingEdit) return;
    let cancelled = false;
    void storageApi
      .readDocFile(docRelPath)
      .then((file) => {
        if (cancelled || loadedPathRef.current !== docRelPath) return;
        setContent(file.content);
        setDiskContent(file.content);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [docRelPath, refreshSignal]);

  /** 副面板链接点击：页内 `#章节锚点` 仅滚动副面板自身，跨文档链接再交由主工作区打开 */
  const handleSecondaryNavigateLink = useCallback(
    (href: string) => {
      if (href.startsWith('#')) {
        const anchor = href.slice(1);
        const toc = extractToc(contentRef.current);
        const hit = matchHeadingByAnchor(toc, anchor);
        if (hit) {
          if (!isSameAsPrimaryRef.current && mode === 'edit') {
            editorRef.current?.scrollToHeadingIndex(hit.index);
          } else {
            const el = viewerScrollRef.current?.querySelector<HTMLElement>(
              `#${CSS.escape(hit.item.id)}`,
            );
            el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
          return;
        }
        const directEl = viewerScrollRef.current?.querySelector<HTMLElement>(
          `#${CSS.escape(anchor)}`,
        );
        if (directEl) {
          directEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
          return;
        }
        return;
      }
      onNavigateDocLink(href, docRelPath);
    },
    [docRelPath, mode, onNavigateDocLink],
  );

  // 加载副文档正文（在 cleanup 闭包中锁定旧路径，绝不写串到切换后的新文档）
  useEffect(() => {
    const mountedPath = docRelPath;
    setPickerOpen(false);
    if (!mountedPath) {
      setLoadedPath(null);
      setReadError(null);
      setContent('');
      setDiskContent('');
      setImageDataMap({});
      return;
    }
    if (isPdfDocPath(mountedPath)) {
      setReadError(null);
      setContent('');
      setDiskContent('');
      setImageDataMap({});
      setLoadedPath(mountedPath);
      return;
    }
    let cancelled = false;
    setLoadedPath(null);
    setReadError(null);
    setImageDataMap({});
    void storageApi
      .readDocFile(mountedPath)
      .then((file) => {
        if (cancelled) return;
        setReadError(null);
        setContent(file.content);
        setDiskContent(file.content);
        setLoadedPath(mountedPath);
      })
      .catch((err) => {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : String(err);
          setContent('');
          setDiskContent('');
          setLoadedPath(null);
          setReadError(msg || (zh ? '无法读取该文档' : 'Failed to read document'));
          setMode('view');
        }
      });
    return () => {
      cancelled = true;
      if (loadedPathRef.current === mountedPath) {
        void flushSecondary(mountedPath);
      }
    };
  }, [docRelPath, flushSecondary]);

  // 顶部换篇弹层真实尺寸测量与视口边界防裁切定位
  useLayoutEffect(() => {
    if (!pickerOpen) {
      setPickerCoords(null);
      return;
    }
    const compute = () => {
      const trigger = pickerTriggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const margin = 8;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const width = Math.min(352, Math.max(260, vw - margin * 2));
      const estHeight = pickerPopoverRef.current?.getBoundingClientRect().height || 440;

      let left = rect.left;
      if (left + width > vw - margin) {
        left = vw - width - margin;
      }
      if (left < margin) {
        left = margin;
      }

      let top = rect.bottom + 6;
      if (top + estHeight > vh - margin) {
        const flipped = rect.top - 6 - estHeight;
        if (flipped >= margin) {
          top = flipped;
        } else {
          top = Math.max(margin, vh - estHeight - margin);
        }
      }
      setPickerCoords({ top, left, width });
    };
    compute();
    window.addEventListener('resize', compute);
    return () => window.removeEventListener('resize', compute);
  }, [pickerOpen]);

  // 捕获阶段监听浮层外部点击与 Escape 关闭（输入搜索词时首次 Esc 交给输入框先清搜索词）
  useEffect(() => {
    if (!pickerOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (pickerPopoverRef.current?.contains(target)) return;
      if (pickerTriggerRef.current?.contains(target)) return;
      setPickerOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || isImeComposing(e)) return;
      const target = e.target as HTMLElement | null;
      const isNonEmptyPickerInput =
        Boolean(target) &&
        target?.tagName === 'INPUT' &&
        Boolean(pickerPopoverRef.current?.contains(target)) &&
        (target as HTMLInputElement).value.length > 0;
      if (isNonEmptyPickerInput) {
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      setPickerOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [pickerOpen]);

  // 解析副文档中的工作区附件或外部挂载根本地图片（仅在正文已匹配当前副文档路径时解析）
  useEffect(() => {
    if (!docRelPath || !isTauriRuntime() || loadedPath !== docRelPath || !content.includes('![')) {
      return;
    }
    let cancelled = false;
    const rootId = getDocRootId(docRelPath);
    const regex = /!\[[^\]]*\]\(([^)\n]+)\)/g;
    const needed: Array<{ mdSrc: string; cacheKey: string; attRel?: string }> = [];
    const hits: Record<string, string> = {};
    let m: RegExpExecArray | null;
    while ((m = regex.exec(content)) !== null) {
      const mdSrc = parseMarkdownImageTarget(m[1]);
      if (!mdSrc || hits[mdSrc]) continue;
      if (rootId) {
        const ref = classifyDocAssetRef(mdSrc);
        if (ref.kind !== 'local' || !ref.target) continue;
        const cacheKey = buildExternalAssetCacheKey(rootId, docRelPath, ref.target);
        const cached = workspaceImageCache.get(cacheKey);
        if (cached) {
          hits[mdSrc] = cached;
        } else if (!workspaceImageCache.hasFailed(cacheKey)) {
          needed.push({ mdSrc, cacheKey });
        }
      } else {
        const attRel = extractWorkspaceAttachmentRelPath(mdSrc);
        if (!attRel) continue;
        const cached = workspaceImageCache.get(attRel);
        if (cached) {
          hits[mdSrc] = cached;
        } else if (!workspaceImageCache.hasFailed(attRel)) {
          needed.push({ mdSrc, cacheKey: attRel, attRel });
        }
      }
    }
    if (Object.keys(hits).length > 0) {
      setImageDataMap((prev) => ({ ...prev, ...hits }));
    }
    if (needed.length === 0) return;
    void Promise.all(
      needed.map(async ({ mdSrc, cacheKey, attRel }) => {
        try {
          const url = rootId
            ? await storageApi.readDocAssetDataUrl(docRelPath, mdSrc)
            : await storageApi.readAttachmentDataUrl(attRel ?? '');
          if (url) {
            workspaceImageCache.set(cacheKey, url);
            return [mdSrc, url] as const;
          }
          workspaceImageCache.markFailed(cacheKey);
          return null;
        } catch {
          workspaceImageCache.markFailed(cacheKey);
          return null;
        }
      }),
    ).then((pairs) => {
      if (cancelled) return;
      const patch: Record<string, string> = {};
      for (const p of pairs) {
        if (p) patch[p[0]] = p[1];
      }
      if (Object.keys(patch).length > 0) {
        setImageDataMap((prev) => ({ ...prev, ...patch }));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [content, loadedPath, docRelPath, dataDir, storageMode]);

  const handleSecondaryChange = (nextMd: string, sourceDocPath?: string) => {
    if (sourceDocPath && sourceDocPath !== loadedPathRef.current) {
      void flushSecondary(sourceDocPath, nextMd);
      return;
    }
    const p = loadedPathRef.current;
    if (!p || p !== pathRef.current) return;
    setContent(nextMd);
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      void flushSecondary(p, nextMd);
    }, 500);
  };

  /** 切换对照文档（先确保当前副文档未落盘改动安全刷盘） */
  const handlePickSecondaryDoc = useCallback(
    (nextPath: string) => {
      setPickerOpen(false);
      if (!nextPath) return;
      if (nextPath === docRelPath) return;
      if (docRelPath) {
        void flushSecondary(docRelPath).then(() => onSelectDoc(nextPath));
      } else {
        onSelectDoc(nextPath);
      }
    },
    [docRelPath, flushSecondary, onSelectDoc],
  );

  const docRoots = useWorkbenchStore((s) => s.docRoots);
  const rootDisplayNames = buildRootDisplayNameMap(docRoots);
  const parsedSecondary = parseVirtualDocPath(docRelPath);
  const isSecondaryPdf = isPdfDocPath(docRelPath);
  const docTitle = docRelPath ? stripDocExtension(getBaseName(docRelPath)) : '';
  let docParentDir = '';
  let docDisplayPath = docRelPath;
  if (docRelPath) {
    if (parsedSecondary.rootId) {
      const rootLabel = rootDisplayNames[parsedSecondary.rootId] ?? parsedSecondary.rootId;
      const innerParent = getParentRelPath(parsedSecondary.relPath);
      docParentDir = innerParent ? `${rootLabel}/${innerParent}` : rootLabel;
      docDisplayPath = parsedSecondary.relPath
        ? `${rootLabel}/${parsedSecondary.relPath}`
        : rootLabel;
    } else {
      docParentDir = getParentRelPath(docRelPath);
    }
  }

  let headerTitleArea: React.ReactNode;
  if (isPickingMode) {
    headerTitleArea = (
      <div className="flex items-center gap-1.5 min-w-0 flex-1 pl-0.5">
        <Columns2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
        <span className="text-[12.5px] font-medium truncate" style={{ color: 'var(--text-1)' }}>
          {zh ? '双文档对照' : 'Compare Docs'}
        </span>
      </div>
    );
  } else {
    headerTitleArea = (
      <div className="flex items-center gap-1.5 min-w-0 flex-1">
        <button
          ref={pickerTriggerRef}
          type="button"
          onClick={() => setPickerOpen((v) => !v)}
          title={
            zh
              ? `切换对照文档 · ${docDisplayPath}`
              : `Switch compared document · ${docDisplayPath}`
          }
          className="h-7 px-1.5 rounded-[7px] inline-flex items-center gap-1.5 min-w-0 max-w-full hover:bg-[var(--bg-subtle-hover)] ap-ease"
          style={{
            background: pickerOpen ? 'var(--accent-soft)' : 'transparent',
          }}
        >
          <FileText className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
          <span
            className="text-[12.5px] font-medium truncate"
            style={{ color: pickerOpen ? 'var(--accent)' : 'var(--text-1)' }}
          >
            {docTitle}
          </span>
          {docParentDir && !compactPadding && (
            <span
              className="text-[11px] truncate max-w-[110px] hidden sm:inline"
              style={{ color: 'var(--text-4)' }}
            >
              {docParentDir}
            </span>
          )}
          <ChevronDown
            className="w-3 h-3 shrink-0 opacity-70"
            style={{
              color: pickerOpen ? 'var(--accent)' : 'var(--text-3)',
              transform: pickerOpen ? 'rotate(180deg)' : 'none',
              transition: 'transform 150ms ease',
            }}
          />
        </button>
        {saving && (
          <span className="text-[10.5px] shrink-0" style={{ color: 'var(--text-4)' }}>
            {zh ? '保存中…' : 'Saving…'}
          </span>
        )}
      </div>
    );
  }

  let modeControlEl: React.ReactNode = null;
  if (!isPickingMode && !isSecondaryPdf && !readError) {
    if (isSameAsPrimary) {
      modeControlEl = (
        <span
          className="text-[10.5px] px-2 py-0.5 rounded-[5px]"
          style={{ background: 'var(--bg-subtle)', color: 'var(--text-4)' }}
          title={
            zh
              ? '当前与左侧为同一文档，右侧锁定为只读对照以防并发覆盖'
              : 'Same doc as left pane; read-only to prevent overwrite'
          }
        >
          {zh ? '同篇只读' : 'Read-only'}
        </span>
      );
    } else {
      let modeBtnBody: React.ReactNode;
      if (mode === 'edit') {
        modeBtnBody = (
          <>
            <Eye className="w-3 h-3" />
            <span>{zh ? '阅读' : 'View'}</span>
          </>
        );
      } else {
        modeBtnBody = (
          <>
            <Pencil className="w-3 h-3" />
            <span>{zh ? '编辑' : 'Edit'}</span>
          </>
        );
      }
      modeControlEl = (
        <button
          type="button"
          onClick={() => {
            pendingScrollRatioRef.current = captureSecondaryScrollRatio();
            if (mode === 'edit') {
              void flushSecondary(docRelPath).then(() => setMode('view'));
            } else {
              pendingFocusEditorRef.current = true;
              setMode('edit');
            }
          }}
          className="h-6 px-2 rounded-[6px] inline-flex items-center gap-1 text-[11px] font-medium hover:bg-[var(--bg-subtle-hover)]"
          style={{
            background: mode === 'edit' ? 'var(--accent-soft)' : 'transparent',
            color: mode === 'edit' ? 'var(--accent)' : 'var(--text-2)',
          }}
        >
          {modeBtnBody}
        </button>
      );
    }
  }

  let syncScrollTitle = zh ? '开启与主文档同步滚动' : 'Enable sync scroll with primary doc';
  if (syncScrollEnabled) {
    syncScrollTitle = zh
      ? '已开启与主文档同步滚动（点击关闭）'
      : 'Sync scroll enabled (click to disable)';
  }

  return (
    <div
      data-secondary-doc-pane="1"
      className="h-full min-w-0 flex flex-col overflow-hidden"
      style={{
        borderLeft: '1px solid var(--hairline)',
        background: 'var(--bg-card)',
      }}
    >
      <div
        className="h-[38px] px-2.5 flex items-center justify-between gap-2 shrink-0 select-none"
        style={{
          background: 'color-mix(in srgb, var(--bg-subtle) 55%, var(--bg-card))',
          borderBottom: '1px solid var(--hairline-soft)',
        }}
      >
        {headerTitleArea}

        <div className="flex items-center gap-1 shrink-0">
          {!isPickingMode && onToggleSyncScroll && (
            <button
              type="button"
              onClick={onToggleSyncScroll}
              title={syncScrollTitle}
              aria-label={zh ? '同步滚动开关' : 'Toggle sync scroll'}
              className="w-6 h-6 rounded-[6px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)] ap-ease"
              style={{
                background: syncScrollEnabled ? 'var(--accent-soft)' : 'transparent',
                color: syncScrollEnabled ? 'var(--accent)' : 'var(--text-3)',
              }}
            >
              <Link2 className="w-3.5 h-3.5" />
            </button>
          )}
          {!isPickingMode && !isSameAsPrimary && onSwapWithPrimary && (
            <button
              type="button"
              onClick={() => {
                void flushSecondary(docRelPath).then(() => onSwapWithPrimary());
              }}
              title={zh ? '与左侧主文档互换位置' : 'Swap with primary document'}
              aria-label={zh ? '与左侧主文档互换位置' : 'Swap with primary document'}
              className="w-6 h-6 rounded-[6px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)] ap-ease"
              style={{ color: 'var(--text-3)' }}
            >
              <ArrowLeftRight className="w-3.5 h-3.5" />
            </button>
          )}
          {modeControlEl}
          <button
            type="button"
            onClick={() => {
              if (docRelPath) {
                void flushSecondary(docRelPath).finally(onClose);
              } else {
                onClose();
              }
            }}
            title={zh ? '关闭对照栏' : 'Close side pane'}
            className="w-6 h-6 rounded-[6px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)]"
            style={{ color: 'var(--text-3)' }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* 顶部胶囊触发的 Portal 换篇浮层（层级 z-48 严格低于全屏模态框） */}
      {!isPickingMode &&
        pickerOpen &&
        createPortal(
          <div
            ref={pickerPopoverRef}
            data-kb-popover="1"
            data-tauri-drag-region="false"
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              top: pickerCoords ? pickerCoords.top : -9999,
              left: pickerCoords ? pickerCoords.left : -9999,
              width: pickerCoords ? `${pickerCoords.width}px` : '340px',
              visibility: pickerCoords ? 'visible' : 'hidden',
              zIndex: 48,
            }}
            className="rounded-[12px] ap-glass-float overflow-hidden"
          >
            <SecondaryDocPicker
              variant="popover"
              docEntries={docEntries}
              sortBy={sortBy}
              docOrder={docOrder}
              openTabs={openTabs}
              pinnedDocs={pinnedDocs}
              primaryDocPath={primaryDocPath}
              currentSecondaryPath={docRelPath}
              lang={lang}
              onSelect={handlePickSecondaryDoc}
              onClose={() => setPickerOpen(false)}
            />
          </div>,
          document.body,
        )}

      <div className="flex-1 min-h-0 overflow-hidden">
        {(() => {
          if (isPickingMode) {
            return (
              <SecondaryDocPicker
                variant="panel"
                docEntries={docEntries}
                sortBy={sortBy}
                docOrder={docOrder}
                openTabs={openTabs}
                pinnedDocs={pinnedDocs}
                primaryDocPath={primaryDocPath}
                currentSecondaryPath={null}
                lastClosedSecondaryPath={lastClosedSecondaryPath}
                lang={lang}
                onSelect={handlePickSecondaryDoc}
                onClose={onClose}
              />
            );
          }
          if (isSecondaryPdf) {
            return (
              <Suspense
                fallback={
                  <div
                    className="h-full flex items-center justify-center text-[12px]"
                    style={{ color: 'var(--text-4)' }}
                  >
                    …
                  </div>
                }
              >
                <LazyDocPdfViewer
                  docRelPath={docRelPath}
                  refreshSignal={refreshSignal}
                  lang={lang}
                  onScrollRatioChange={(ratio) => onScrollRatioChangeRef.current?.(ratio)}
                />
              </Suspense>
            );
          }
          if (readError) {
            return (
              <div className="h-full flex flex-col items-center justify-center gap-2 text-center px-6">
                <div className="text-[13px] font-medium" style={{ color: 'var(--status-orange)' }}>
                  {zh ? '当前文档无法以只读或编辑模式打开' : 'Unable to open this document'}
                </div>
                <div className="text-[12px] max-w-[360px] break-words" style={{ color: 'var(--text-3)' }}>
                  {readError}
                </div>
              </div>
            );
          }
          if (loadedPath !== docRelPath) {
            return (
              <div
                className="h-full flex items-center justify-center text-[12px]"
                style={{ color: 'var(--text-4)' }}
              >
                …
              </div>
            );
          }
          if (mode === 'view' || isSameAsPrimary) {
            return (
              <div
                ref={viewerScrollRef}
                onScroll={() => {
                  const el = viewerScrollRef.current;
                  if (!el || !onScrollRatioChangeRef.current) return;
                  const max = Math.max(1, el.scrollHeight - el.clientHeight);
                  onScrollRatioChangeRef.current(Math.min(1, Math.max(0, el.scrollTop / max)));
                }}
                className={`h-full overflow-y-auto ${compactPadding ? 'pl-7 pr-4 py-4' : 'pl-8 pr-6 py-5'}`}
              >
                <DocMarkdownViewer
                  markdown={content}
                  imageDataMap={imageDataMap}
                  onToggleTask={
                    isSameAsPrimary
                      ? undefined
                      : (idx) => {
                          const nextMd = toggleMarkdownTaskItem(content, idx);
                          setContent(nextMd);
                          void flushSecondary(docRelPath, nextMd);
                        }
                  }
                  onNavigateDocLink={handleSecondaryNavigateLink}
                  onOcrImage={onOcrImage}
                  onRequestQuickEdit={
                    isSameAsPrimary
                      ? undefined
                      : () => {
                          pendingScrollRatioRef.current = captureSecondaryScrollRatio();
                          pendingFocusEditorRef.current = true;
                          setMode('edit');
                        }
                  }
                />
              </div>
            );
          }
          return (
            <DocMarkdownEditor
              key={`secondary:${docRelPath}`}
              docRelPath={docRelPath}
              value={content}
              docEntries={docEntries}
              recentDocPaths={openTabs}
              imageDataMap={imageDataMap}
              onChange={handleSecondaryChange}
              onManualSave={(latestMd) => {
                if (latestMd !== undefined) {
                  void flushSecondary(docRelPath, latestMd);
                } else {
                  void flushSecondary(docRelPath);
                }
              }}
              onImageStored={(mdSrc, dataUrl) =>
                setImageDataMap((prev) => ({ ...prev, [mdSrc]: dataUrl }))
              }
              onNavigateDocLink={handleSecondaryNavigateLink}
              onScrollProgressChange={(ratio) => onScrollRatioChangeRef.current?.(ratio)}
              compactPadding={compactPadding}
              onLocalizeExternalImage={
                onLocalizeExternalImage
                  ? (url, updateSrc) =>
                      onLocalizeExternalImage(url, (nextMdSrc, nextDataUrl) => {
                        setImageDataMap((prev) => ({ ...prev, [nextMdSrc]: nextDataUrl }));
                        updateSrc(nextMdSrc, nextDataUrl);
                      })
                  : undefined
              }
              onOcrImage={onOcrImage}
              controlRef={editorRef}
            />
          );
        })()}
      </div>
    </div>
  );
}
