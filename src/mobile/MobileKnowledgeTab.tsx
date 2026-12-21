import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronRight,
  Copy,
  Edit3,
  Eye,
  FilePlus2,
  FileText,
  Folder,
  FolderPlus,
  ImagePlus,
  Loader2,
  MoreHorizontal,
  Pencil,
  Save,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { Lang } from '@/domain/types';
import {
  ensureMdFileName,
  extractToc,
  getBaseName,
  getParentRelPath,
  joinDocRelPath,
  matchHeadingByAnchor,
  normalizeDocRelPath,
  resolveDocRelativeLink,
  sanitizeEntryName,
  stripMdExtension,
  type DocEntry,
  type DocFileContent,
  type DocSearchHit,
} from '@/domain/docs';
import { markdownToHtml } from '@/domain/markdown';
import {
  attachmentRelPathToMobileUrl,
  buildRelativeAttachmentMarkdown,
  toggleCheckboxInMarkdown,
} from '@/domain/mobileSync';
import { formatMobileApiError, mobileApi, MobileApiError } from './api';
import type { MobileConfirmOptions } from './MobileConfirmDialog';

interface PromptModalState {
  kind: 'new-doc' | 'new-folder' | 'rename';
  initialValue: string;
  targetRelPath?: string;
  isDir?: boolean;
}

/** 计算知识库新建/重命名输入弹窗的标题与占位提示（区分目录与文档） */
function resolvePromptDialogCopy(modal: PromptModalState, zh: boolean): { title: string; placeholder: string } {
  if (modal.kind === 'new-folder') {
    return {
      title: zh ? '新建文件夹' : 'New Folder',
      placeholder: zh ? '输入文件夹名' : 'Folder name',
    };
  }
  if (modal.kind === 'new-doc') {
    return {
      title: zh ? '新建 Markdown 文档' : 'New Document',
      placeholder: zh ? '输入文档标题' : 'Document title',
    };
  }
  if (modal.isDir) {
    return {
      title: zh ? '重命名文件夹' : 'Rename Folder',
      placeholder: zh ? '输入新的文件夹名' : 'New folder name',
    };
  }
  return {
    title: zh ? '重命名文档' : 'Rename Document',
    placeholder: zh ? '输入新的文档标题' : 'New document title',
  };
}

interface MobileKnowledgeTabProps {
  lang: Lang;
  docsTree: DocEntry[];
  externalOpenDocPath: string | null;
  onConsumeExternalOpenDoc: () => void;
  onRefreshDocsTree: () => Promise<void>;
  onPreviewImage: (url: string) => void;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
  requestConfirm: (options: MobileConfirmOptions) => Promise<boolean>;
  onDirtyChange?: (dirty: boolean) => void;
  onBackDepthChange?: (depth: number) => void;
  backHandlerRef?: MutableRefObject<(() => void) | null>;
}

function formatUpdated(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${m}-${day} ${hh}:${mm}`;
}

export function MobileKnowledgeTab({
  lang,
  docsTree,
  externalOpenDocPath,
  onConsumeExternalOpenDoc,
  onRefreshDocsTree,
  onPreviewImage,
  onToast,
  requestConfirm,
  onDirtyChange,
  onBackDepthChange,
  backHandlerRef,
}: MobileKnowledgeTabProps) {
  const zh = lang !== 'en';

  const [currentDir, setCurrentDir] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<DocSearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);

  // Active open document state
  const [activeDoc, setActiveDoc] = useState<DocFileContent | null>(null);
  const [loadingDoc, setLoadingDoc] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editTab, setEditTab] = useState<'source' | 'preview'>('source');
  const [draftContent, setDraftContent] = useState('');
  const [savingDoc, setSavingDoc] = useState(false);
  const [uploadingImg, setUploadingImg] = useState(false);
  const [uploadPercent, setUploadPercent] = useState(0);
  const [copiedMd, setCopiedMd] = useState(false);
  const [docMenuOpen, setDocMenuOpen] = useState(false);
  const [entryMenuPath, setEntryMenuPath] = useState<string | null>(null);
  const [conflictDiskDoc, setConflictDiskDoc] = useState<DocFileContent | null>(null);

  // Create / Rename modal
  const [promptModal, setPromptModal] = useState<PromptModalState | null>(null);
  const [promptValue, setPromptValue] = useState('');
  const [promptBusy, setPromptBusy] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const imgInputRef = useRef<HTMLInputElement | null>(null);
  const togglingCheckboxRef = useRef(false);

  const isDocDirty = Boolean(activeDoc && editing && draftContent !== activeDoc.content);

  useEffect(() => {
    onDirtyChange?.(isDocDirty);
  }, [isDocDirty, onDirtyChange]);

  useEffect(() => {
    return () => {
      onDirtyChange?.(false);
    };
  }, [onDirtyChange]);

  /** 关闭当前打开的文档详情（存在未保存内容时弹自绘确认框防丢稿） */
  const handleCloseActiveDoc = useCallback(async () => {
    if (isDocDirty) {
      const ok = await requestConfirm({
        title: zh ? '放弃未保存的文档修改？' : 'Discard unsaved document changes?',
        body: zh
          ? '当前文档仍有未保存内容，返回后修改将丢失。'
          : 'Your edits to this document have not been saved yet.',
        confirmLabel: zh ? '放弃修改' : 'Discard',
        cancelLabel: zh ? '继续编辑' : 'Keep Editing',
        danger: true,
      });
      if (!ok) return;
    }
    setDocMenuOpen(false);
    setActiveDoc(null);
    setEditing(false);
    setConflictDiskDoc(null);
  }, [isDocDirty, requestConfirm, zh]);

  // 计算知识库内部可返回层数（弹窗 / 文档详情 / 子目录深度）并注册移动端返回键处理回调
  const backDepth = useMemo(() => {
    let depth = 0;
    if (currentDir) depth += 1;
    if (activeDoc) depth += 1;
    if (promptModal) depth += 1;
    return depth;
  }, [currentDir, activeDoc, promptModal]);

  useEffect(() => {
    onBackDepthChange?.(backDepth);
  }, [backDepth, onBackDepthChange]);

  useEffect(() => {
    if (!backHandlerRef) return;
    backHandlerRef.current =
      backDepth > 0
        ? () => {
            if (promptModal) {
              setPromptModal(null);
              return;
            }
            if (docMenuOpen) {
              setDocMenuOpen(false);
              return;
            }
            if (entryMenuPath) {
              setEntryMenuPath(null);
              return;
            }
            if (activeDoc) {
              void handleCloseActiveDoc();
              return;
            }
            if (currentDir) {
              setCurrentDir(getParentRelPath(currentDir));
            }
          }
        : null;
    return () => {
      backHandlerRef.current = null;
    };
  }, [
    backHandlerRef,
    backDepth,
    promptModal,
    docMenuOpen,
    entryMenuPath,
    activeDoc,
    currentDir,
    handleCloseActiveDoc,
  ]);

  const openDocument = async (relPath: string, startInEdit = false) => {
    setLoadingDoc(true);
    try {
      const doc = await mobileApi.readDocFile(relPath);
      setActiveDoc(doc);
      setDraftContent(doc.content);
      setEditing(startInEdit);
      setEditTab('source');
      setConflictDiskDoc(null);
    } catch (err) {
      pendingAnchorRef.current = null;
      onToast(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setLoadingDoc(false);
    }
  };

  // Support external navigation (from Global Search or Review/Notes save)
  useEffect(() => {
    if (!externalOpenDocPath) return;
    const target = externalOpenDocPath;
    onConsumeExternalOpenDoc();
    setCurrentDir(getParentRelPath(target));
    void openDocument(target, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalOpenDocPath]);

  // Debounced full-text doc search
  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchHits(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    const timer = setTimeout(() => {
      void mobileApi
        .searchDocs(q)
        .then((hits) => setSearchHits(hits))
        .catch(() => setSearchHits([]))
        .finally(() => setSearching(false));
    }, 220);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Entries in currentDir
  const visibleEntries = useMemo(() => {
    const normDir = normalizeDocRelPath(currentDir);
    return docsTree
      .filter((e) => getParentRelPath(e.relPath) === normDir)
      .sort((a, b) => {
        if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
        return b.updatedAt - a.updatedAt || a.name.localeCompare(b.name);
      });
  }, [docsTree, currentDir]);

  const breadcrumbs = useMemo(() => {
    const norm = normalizeDocRelPath(currentDir);
    if (!norm) return [];
    const parts = norm.split('/');
    return parts.map((name, idx) => ({
      name,
      relPath: parts.slice(0, idx + 1).join('/'),
    }));
  }, [currentDir]);

  const readProseRef = useRef<HTMLDivElement | null>(null);
  const pendingAnchorRef = useRef<string | null>(null);
  const [mobileThemeEpoch, setMobileThemeEpoch] = useState(0);

  // 监听移动端根节点 data-theme / data-skin 变化，自动重绘 Mermaid 矢量图
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const obs = new MutationObserver(() => {
      setMobileThemeEpoch((n) => n + 1);
    });
    obs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-skin'],
    });
    return () => obs.disconnect();
  }, []);

  const renderedReadHtml = useMemo(() => {
    if (!activeDoc) return '';
    return markdownToHtml(editing ? draftContent : activeDoc.content, {
      addHeadingIds: true,
      allowInternalLinks: true,
      renderImageCaptions: true,
      lang,
      resolveImageSrc: (src) => attachmentRelPathToMobileUrl(src) ?? src,
    });
  }, [activeDoc, editing, draftContent, lang]);

  // 跨文档带 `#章节锚点` 跳转加载完成后自动定位至对应标题
  useEffect(() => {
    const anchor = pendingAnchorRef.current;
    if (!anchor || !activeDoc || !renderedReadHtml) return;
    pendingAnchorRef.current = null;
    const toc = extractToc(editing ? draftContent : activeDoc.content);
    const hit = matchHeadingByAnchor(toc, anchor);
    const targetId = hit ? hit.item.id : anchor;
    const timer = setTimeout(() => {
      const el = readProseRef.current?.querySelector<HTMLElement>(`#${CSS.escape(targetId)}`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 100);
    return () => clearTimeout(timer);
  }, [activeDoc, draftContent, editing, renderedReadHtml]);

  // 移动端按需异步增强：表格列对齐、代码语法高亮、KaTeX 公式与 Mermaid 图表（零增加移动端首屏体积）
  useEffect(() => {
    const root = readProseRef.current;
    if (!root || !renderedReadHtml) return;
    let cancelled = false;
    const cleanups: Array<() => void> = [];

    const wrappers = Array.from(root.querySelectorAll('.tableWrapper[data-col-align]'));
    for (const wrap of wrappers) {
      const aligns = (wrap.getAttribute('data-col-align') || '').split(',');
      for (const row of Array.from(wrap.querySelectorAll('tr'))) {
        const cells = Array.from(row.children) as HTMLElement[];
        cells.forEach((cell, idx) => {
          const a = aligns[idx]?.trim();
          if (a === 'left' || a === 'center' || a === 'right') cell.style.textAlign = a;
        });
      }
    }

    const codeNodes = Array.from(root.querySelectorAll<HTMLElement>('pre > code'));
    const mermaidNodes: HTMLElement[] = [];
    const highlightNodes: Array<{ el: HTMLElement; lang: string; raw: string }> = [];
    for (const el of codeNodes) {
      const langClass = el.className.match(/language-([^\s]+)/)?.[1] || '';
      if (langClass.toLowerCase() === 'mermaid') {
        mermaidNodes.push(el);
      } else if (langClass) {
        highlightNodes.push({ el, lang: langClass, raw: el.textContent || '' });
      }
    }

    if (highlightNodes.length > 0) {
      void import('@/services/codeHighlight').then(
        async ({ ensureCodeLanguageLoaded, highlightCodeToHtml }) => {
          // 直接按 DOM 实际提取的语种列表并发按需加载，覆盖列表缩进与引用内嵌套代码块
          const uniqueLangs = Array.from(new Set(highlightNodes.map((item) => item.lang)));
          await Promise.all(uniqueLangs.map((langId) => ensureCodeLanguageLoaded(langId)));
          if (cancelled) return;
          for (const item of highlightNodes) {
            item.el.innerHTML = highlightCodeToHtml(item.raw, item.lang);
          }
        },
      );
    }

    if (mermaidNodes.length > 0) {
      void import('@/services/mermaidRender').then(
        async ({ renderMermaidToSvg, resolveCurrentSkinId, resolveCurrentThemeMode }) => {
          const theme = resolveCurrentThemeMode();
          const skin = resolveCurrentSkinId();
          for (const el of mermaidNodes) {
            if (cancelled) return;
            const pre = el.parentElement;
            if (!pre || !pre.parentNode) continue;
            const raw = el.textContent || '';
            const res = await renderMermaidToSvg(raw, theme, skin);
            if (!cancelled && res.svg && pre.parentNode) {
              const box = document.createElement('div');
              box.className = 'ap-mermaid-stage';
              box.innerHTML = res.svg;
              pre.parentNode.insertBefore(box, pre);
              pre.style.display = 'none';
              cleanups.push(() => {
                box.remove();
                pre.style.display = '';
              });
            }
          }
        },
      );
    }

    const mathBlocks = Array.from(root.querySelectorAll<HTMLElement>('[data-type="mathBlock"]'));
    const mathInlines = Array.from(root.querySelectorAll<HTMLElement>('[data-type="mathInline"]'));
    if (mathBlocks.length > 0 || mathInlines.length > 0) {
      void import('@/services/mathRender').then(async ({ renderMathToHtml }) => {
        for (const el of mathBlocks) {
          if (cancelled) return;
          const latex = el.getAttribute('data-latex') || '';
          const res = await renderMathToHtml(latex, true);
          if (!cancelled && res.html) el.innerHTML = res.html;
        }
        for (const el of mathInlines) {
          if (cancelled) return;
          const latex = el.getAttribute('data-latex') || '';
          const res = await renderMathToHtml(latex, false);
          if (!cancelled && res.html) el.innerHTML = res.html;
        }
      });
    }

    return () => {
      cancelled = true;
      cleanups.forEach((fn) => fn());
    };
  }, [renderedReadHtml, mobileThemeEpoch, activeDoc, editing, editTab, draftContent]);

  const handleSaveDoc = async (force = false) => {
    if (!activeDoc) return;
    setSavingDoc(true);
    try {
      const saved = await mobileApi.writeDocFile({
        relPath: activeDoc.relPath,
        content: draftContent,
        expectedUpdatedAt: activeDoc.updatedAt,
        force,
      });
      setActiveDoc(saved);
      setDraftContent(saved.content);
      setConflictDiskDoc(null);
      setEditing(false);
      await onRefreshDocsTree();
      onToast(zh ? '文档已保存' : 'Document saved', 'ok');
    } catch (err) {
      if (err instanceof MobileApiError && err.status === 409) {
        const data = err.data as { disk?: DocFileContent } | undefined;
        if (data?.disk) {
          setConflictDiskDoc(data.disk);
          return;
        }
      }
      onToast(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setSavingDoc(false);
    }
  };

  const handleReadAreaClick = async (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;

    const anchor = target.closest('a') as HTMLAnchorElement | null;
    if (anchor) {
      const docLink = anchor.getAttribute('data-doc-link');
      const rawHref = anchor.getAttribute('href') || '';
      if (docLink || rawHref.startsWith('#')) {
        e.preventDefault();
        const targetHref = docLink || rawHref;
        if (targetHref.startsWith('#')) {
          let anchorText = targetHref.slice(1);
          try {
            anchorText = decodeURIComponent(anchorText);
          } catch {
            // 保留原始锚点文本
          }
          let targetId = anchorText;
          if (activeDoc && !anchorText.startsWith('fn-') && !anchorText.startsWith('fnref-')) {
            const toc = extractToc(editing ? draftContent : activeDoc.content);
            const hit = matchHeadingByAnchor(toc, anchorText);
            if (hit) targetId = hit.item.id;
          }
          const el = readProseRef.current?.querySelector(
            `#${CSS.escape(targetId)}`,
          ) as HTMLElement | null;
          el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          return;
        }
        if (activeDoc) {
          const resolved = resolveDocRelativeLink(activeDoc.relPath, targetHref);
          if (resolved?.targetDocRelPath) {
            if (resolved.anchor) {
              pendingAnchorRef.current = resolved.anchor;
            }
            if (resolved.targetDocRelPath === activeDoc.relPath && resolved.anchor) {
              const toc = extractToc(editing ? draftContent : activeDoc.content);
              const hit = matchHeadingByAnchor(toc, resolved.anchor);
              const targetId = hit ? hit.item.id : resolved.anchor;
              pendingAnchorRef.current = null;
              const el = readProseRef.current?.querySelector(
                `#${CSS.escape(targetId)}`,
              ) as HTMLElement | null;
              el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              return;
            }
            await openDocument(resolved.targetDocRelPath);
            return;
          }
        }
      }
    }

    if (target.tagName === 'IMG') {
      const src = (target as HTMLImageElement).getAttribute('src');
      if (src) onPreviewImage(src);
      return;
    }

    if (target.tagName === 'INPUT' && (target as HTMLInputElement).type === 'checkbox') {
      // 阻止浏览器先行切换 DOM 勾选态，待服务端通过乐观锁校验后再由新状态统一驱动渲染，防失败或冲突时界面与磁盘不一致
      e.preventDefault();
      if (!activeDoc || editing || togglingCheckboxRef.current) return;
      const container = e.currentTarget;
      const boxes = Array.from(container.querySelectorAll('input[type="checkbox"]'));
      const idx = boxes.indexOf(target as HTMLInputElement);
      if (idx === -1) return;
      const toggled = toggleCheckboxInMarkdown(activeDoc.content, idx);
      if (toggled === null) return;
      togglingCheckboxRef.current = true;
      try {
        // 携带文档修改时间戳校验冲突，不再强制覆盖，避免静默覆盖桌面端最新修改
        const saved = await mobileApi.writeDocFile({
          relPath: activeDoc.relPath,
          content: toggled,
          expectedUpdatedAt: activeDoc.updatedAt,
        });
        setActiveDoc(saved);
        setDraftContent(saved.content);
        void onRefreshDocsTree();
      } catch (err) {
        if (err instanceof MobileApiError && err.status === 409) {
          const disk =
            err.data && typeof err.data === 'object' && 'disk' in err.data
              ? (err.data as { disk?: DocFileContent }).disk
              : undefined;
          if (disk) {
            setActiveDoc(disk);
            setDraftContent(disk.content);
          } else {
            void mobileApi
              .readDocFile(activeDoc.relPath)
              .then((latest) => {
                setActiveDoc(latest);
                setDraftContent(latest.content);
              })
              .catch(() => {});
          }
          onToast(
            zh
              ? '桌面端已修改此文档，已刷新为最新版本，请重新勾选'
              : 'Document changed on desktop; refreshed to latest version',
            'err',
          );
          return;
        }
        onToast(err instanceof Error ? err.message : String(err), 'err');
      } finally {
        togglingCheckboxRef.current = false;
      }
    }
  };

  const insertMarkdownSnippet = (snippet: string) => {
    const el = textareaRef.current;
    if (!el) {
      setDraftContent((prev) => `${prev}${prev.endsWith('\n') || !prev ? '' : '\n'}${snippet}`);
      return;
    }
    const start = el.selectionStart ?? draftContent.length;
    const end = el.selectionEnd ?? draftContent.length;
    const next = draftContent.slice(0, start) + snippet + draftContent.slice(end);
    setDraftContent(next);
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + snippet.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const handleInsertImage = async (file: File | undefined) => {
    if (!file || !activeDoc) return;
    setUploadingImg(true);
    setUploadPercent(0);
    try {
      const att = await mobileApi.uploadImage(file, {
        onProgress: (pct) => setUploadPercent(pct),
      });
      if (att.relPath) {
        const md = `\n${buildRelativeAttachmentMarkdown(activeDoc.relPath, att.relPath, att.name)}\n`;
        insertMarkdownSnippet(md);
        onToast(zh ? '图片已插入文档' : 'Image inserted', 'ok');
      }
    } catch (err) {
      onToast(formatMobileApiError(err, lang), 'err');
    } finally {
      setUploadingImg(false);
      setUploadPercent(0);
      if (imgInputRef.current) imgInputRef.current.value = '';
    }
  };

  const handleCopyMarkdown = async () => {
    if (!activeDoc) return;
    try {
      await navigator.clipboard.writeText(editing ? draftContent : activeDoc.content);
      setCopiedMd(true);
      onToast(zh ? '已复制 Markdown 原文' : 'Markdown copied', 'ok');
      setTimeout(() => setCopiedMd(false), 1600);
    } catch {
      onToast(zh ? '复制失败' : 'Copy failed', 'err');
    }
  };

  const handleDeleteEntry = async (relPath: string, isDir: boolean) => {
    const baseName = getBaseName(relPath);
    let title: string;
    let body: string;
    if (isDir) {
      title = zh ? `将文件夹「${baseName}」移至回收站？` : `Move folder "${baseName}" to Trash?`;
      body = zh
        ? '该文件夹及其内部文档将被移到电脑的废纸篓 / 回收站，可随时从电脑还原。'
        : 'This folder and its documents will be moved to your computer Trash / Recycle Bin.';
    } else {
      title = zh
        ? `将文档「${stripMdExtension(baseName)}」移至回收站？`
        : `Move "${stripMdExtension(baseName)}" to Trash?`;
      body = zh
        ? '该文档将被移到电脑的废纸篓 / 回收站，可随时从电脑还原。'
        : 'This document will be moved to your computer Trash / Recycle Bin.';
    }
    const ok = await requestConfirm({
      title,
      body,
      confirmLabel: zh ? '移至回收站' : 'Move to Trash',
      danger: true,
    });
    if (!ok) return;
    try {
      await mobileApi.deleteDocEntry(relPath);
      if (activeDoc && (activeDoc.relPath === relPath || activeDoc.relPath.startsWith(`${relPath}/`))) {
        setActiveDoc(null);
        setEditing(false);
      }
      await onRefreshDocsTree();
      onToast(zh ? '已删除' : 'Deleted', 'ok');
    } catch (err) {
      onToast(formatMobileApiError(err, lang), 'err');
    }
  };

  const handleSubmitPrompt = async () => {
    if (!promptModal) return;
    const raw = promptValue.trim();
    if (!raw) return;
    setPromptBusy(true);
    try {
      if (promptModal.kind === 'new-folder') {
        const clean = sanitizeEntryName(raw);
        if (!clean) throw new Error(zh ? '文件夹名无效' : 'Invalid folder name');
        const relPath = joinDocRelPath(currentDir, clean);
        await mobileApi.createDocFolder(relPath);
        await onRefreshDocsTree();
        setPromptModal(null);
        onToast(zh ? '文件夹已创建' : 'Folder created', 'ok');
      } else if (promptModal.kind === 'new-doc') {
        const fileName = ensureMdFileName(raw);
        const relPath = joinDocRelPath(currentDir, fileName);
        const title = stripMdExtension(fileName);
        // 新建文档开启 `createOnly: true`，若同名文件已存在由服务端返回 409 拦截绝不覆写
        const created = await mobileApi.writeDocFile({
          relPath,
          content: `# ${title}\n\n`,
          createOnly: true,
        });
        await onRefreshDocsTree();
        setPromptModal(null);
        setActiveDoc(created);
        setDraftContent(created.content);
        setEditing(true);
        setEditTab('source');
      } else if (promptModal.kind === 'rename' && promptModal.targetRelPath) {
        const parent = getParentRelPath(promptModal.targetRelPath);
        const nextName = promptModal.isDir ? sanitizeEntryName(raw) : ensureMdFileName(raw);
        if (!nextName) throw new Error(zh ? '名称无效' : 'Invalid name');
        const nextRel = joinDocRelPath(parent, nextName);
        const res = await mobileApi.renameDocEntry(promptModal.targetRelPath, nextRel);
        await onRefreshDocsTree();
        if (activeDoc?.relPath === promptModal.targetRelPath) {
          setActiveDoc((prev) => (prev ? { ...prev, relPath: res.relPath } : null));
        }
        setPromptModal(null);
        onToast(zh ? '已重命名' : 'Renamed', 'ok');
      }
    } catch (err) {
      if (
        err instanceof MobileApiError &&
        err.status === 409 &&
        err.data &&
        typeof err.data === 'object' &&
        (err.data as { error?: unknown }).error === 'doc_already_exists'
      ) {
        onToast(
          zh ? '同名文档已存在，请更换名称' : 'A document with this name already exists',
          'err',
        );
      } else {
        onToast(err instanceof Error ? err.message : String(err), 'err');
      }
    } finally {
      setPromptBusy(false);
    }
  };

  const promptCopy = promptModal ? resolvePromptDialogCopy(promptModal, zh) : null;
  const promptDialog =
    promptModal && promptCopy ? (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center p-4"
        style={{ background: 'var(--backdrop-mask)' }}
        onClick={() => setPromptModal(null)}
      >
        <div
          role="dialog"
          aria-modal="true"
          className="w-full max-w-[360px] rounded-[18px] p-4 space-y-3.5 ap-lg ap-lg-thick"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="text-[15px] font-semibold" style={{ color: 'var(--text-1)' }}>
            {promptCopy.title}
          </div>
          <input
            type="text"
            autoFocus
            value={promptValue}
            onChange={(e) => setPromptValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) void handleSubmitPrompt();
            }}
            placeholder={promptCopy.placeholder}
            className="ap-input w-full text-[14px]"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setPromptModal(null)}
              className="px-3.5 py-2 rounded-[10px] text-[13px]"
              style={{ background: 'var(--bg-subtle)', color: 'var(--text-2)' }}
            >
              {zh ? '取消' : 'Cancel'}
            </button>
            <button
              type="button"
              disabled={promptBusy}
              onClick={() => void handleSubmitPrompt()}
              className="ap-btn-primary px-4 py-2 rounded-[10px] text-[13px] font-semibold"
            >
              {zh ? '确定' : 'Confirm'}
            </button>
          </div>
        </div>
      </div>
    ) : null;

  // Document Reading / Editing View
  if (activeDoc) {
    const docTitle = stripMdExtension(getBaseName(activeDoc.relPath));
    let toggleEditPreviewTitle: string;
    if (editTab === 'source') {
      toggleEditPreviewTitle = zh ? '预览' : 'Preview';
    } else {
      toggleEditPreviewTitle = zh ? '源码' : 'Edit';
    }

    return (
      <div className="h-full flex flex-col">
        {/* Document Header */}
        <div
          className="px-3 py-2.5 flex items-center gap-2 shrink-0 m-glass-bar"
          style={{
            borderBottom: '1px solid var(--hairline-soft)',
          }}
        >
          <button
            type="button"
            onClick={() => void handleCloseActiveDoc()}
            className="p-1.5 rounded-[8px] shrink-0"
            style={{ color: 'var(--text-2)' }}
            aria-label={zh ? '返回列表' : 'Back'}
          >
            <ArrowLeft className="w-5 h-5" />
          </button>

          <div className="min-w-0 flex-1">
            <div className="text-[14.5px] font-semibold truncate" style={{ color: 'var(--text-1)' }}>
              {docTitle}
            </div>
            <div className="text-[11px] truncate" style={{ color: 'var(--text-3)' }}>
              {activeDoc.relPath}
            </div>
          </div>

          {editing ? (
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setEditTab((t) => (t === 'source' ? 'preview' : 'source'))}
                className="p-2 rounded-[9px]"
                style={{ background: 'var(--bg-subtle)', color: 'var(--text-2)' }}
                title={toggleEditPreviewTitle}
                aria-label={toggleEditPreviewTitle}
              >
                {editTab === 'source' ? <Eye className="w-4 h-4" /> : <Edit3 className="w-4 h-4" />}
              </button>
              <button
                type="button"
                disabled={savingDoc}
                onClick={() => void handleSaveDoc(false)}
                className="ap-btn-primary px-3 py-1.5 rounded-[9px] text-[13px] font-semibold inline-flex items-center gap-1"
              >
                {savingDoc ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                {zh ? '保存' : 'Save'}
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-1.5 shrink-0 relative">
              <button
                type="button"
                onClick={() => {
                  setDocMenuOpen(false);
                  setDraftContent(activeDoc.content);
                  setEditing(true);
                  setEditTab('source');
                }}
                className="ap-btn-primary px-3 py-1.5 rounded-[9px] text-[13px] font-semibold inline-flex items-center gap-1 whitespace-nowrap"
              >
                <Edit3 className="w-3.5 h-3.5" />
                {zh ? '编辑' : 'Edit'}
              </button>
              <button
                type="button"
                onClick={() => setDocMenuOpen((v) => !v)}
                className="p-2 rounded-[9px]"
                style={{
                  background: docMenuOpen ? 'var(--bg-subtle)' : 'transparent',
                  color: 'var(--text-2)',
                }}
                aria-label={zh ? '更多操作' : 'More actions'}
              >
                <MoreHorizontal className="w-4 h-4" />
              </button>

              {docMenuOpen && (
                <>
                  <div
                    className="fixed inset-0 z-30"
                    onClick={() => setDocMenuOpen(false)}
                  />
                  <div
                    className="absolute right-0 top-full mt-1.5 z-40 w-[164px] rounded-[12px] py-1.5 ap-lg ap-lg-thick"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setDocMenuOpen(false);
                        void handleCopyMarkdown();
                      }}
                      className="w-full px-3.5 py-2.5 text-left text-[13.5px] flex items-center gap-2.5"
                      style={{ color: 'var(--text-1)' }}
                    >
                      {copiedMd ? (
                        <Check className="w-4 h-4 shrink-0" style={{ color: 'var(--status-green)' }} />
                      ) : (
                        <Copy className="w-4 h-4 shrink-0" style={{ color: 'var(--text-2)' }} />
                      )}
                      {zh ? '复制 Markdown' : 'Copy Markdown'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDocMenuOpen(false);
                        setPromptValue(docTitle);
                        setPromptModal({
                          kind: 'rename',
                          initialValue: docTitle,
                          targetRelPath: activeDoc.relPath,
                          isDir: false,
                        });
                      }}
                      className="w-full px-3.5 py-2.5 text-left text-[13.5px] flex items-center gap-2.5"
                      style={{ color: 'var(--text-1)' }}
                    >
                      <Pencil className="w-4 h-4 shrink-0" style={{ color: 'var(--text-2)' }} />
                      {zh ? '重命名文档' : 'Rename'}
                    </button>
                    <div
                      className="my-1"
                      style={{ borderTop: '1px solid var(--hairline-soft)' }}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setDocMenuOpen(false);
                        void handleDeleteEntry(activeDoc.relPath, false);
                      }}
                      className="w-full px-3.5 py-2.5 text-left text-[13.5px] flex items-center gap-2.5"
                      style={{ color: 'var(--status-red)' }}
                    >
                      <Trash2 className="w-4 h-4 shrink-0" />
                      {zh ? '删除文档' : 'Delete'}
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        {/* Editing quick Markdown toolbar (G2 玻璃工具条) */}
        {editing && editTab === 'source' && (
          <div className="px-3 py-1.5 space-y-1.5 shrink-0 ap-lg ap-lg-field" style={{ borderRadius: 0 }}>
            <div className="flex items-center gap-1.5 overflow-x-auto">
              {[
                { label: 'H2', val: '\n## ' },
                { label: 'B', val: zh ? '**文本**' : '**bold**' },
                { label: '- [ ]', val: '\n- [ ] ' },
                { label: zh ? '列表' : 'List', val: '\n- ' },
                { label: zh ? '代码' : 'Code', val: '\n```\n\n```\n' },
                { label: zh ? '引用' : 'Quote', val: '\n> ' },
              ].map((btn) => (
                <button
                  key={btn.label}
                  type="button"
                  onClick={() => insertMarkdownSnippet(btn.val)}
                  className="px-2.5 min-h-[32px] rounded-[8px] text-[12px] font-semibold shrink-0 ap-lg ap-lg-lens"
                  style={{ color: 'var(--text-1)' }}
                >
                  {btn.label}
                </button>
              ))}
              <input
                ref={imgInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => void handleInsertImage(e.target.files?.[0])}
              />
              <button
                type="button"
                disabled={uploadingImg}
                onClick={() => imgInputRef.current?.click()}
                className="px-2.5 py-1 rounded-[7px] text-[12px] font-semibold inline-flex items-center gap-1 shrink-0"
                style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
              >
                {uploadingImg ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>
                      {(() => {
                        if (uploadPercent > 0) return `${uploadPercent}%`;
                        return zh ? '上传中…' : 'Uploading…';
                      })()}
                    </span>
                  </>
                ) : (
                  <>
                    <ImagePlus className="w-3.5 h-3.5" />
                    <span>{zh ? '插图' : 'Photo'}</span>
                  </>
                )}
              </button>
            </div>
            {uploadingImg && (
              <div className="h-1 w-full rounded-full overflow-hidden" style={{ background: 'var(--bg-card)' }}>
                <div
                  className="h-full rounded-full transition-all duration-150"
                  style={{
                    width: `${Math.max(8, uploadPercent)}%`,
                    background: 'var(--accent)',
                  }}
                />
              </div>
            )}
          </div>
        )}

        {/* Conflict Warning Banner */}
        {conflictDiskDoc && (
          <div
            className="mx-4 mt-3 p-3 rounded-[12px] space-y-2 shrink-0"
            style={{
              background: 'var(--status-orange-soft)',
              border: '1px solid var(--status-orange)',
            }}
          >
            <div className="flex items-start gap-2 text-[12.5px]" style={{ color: 'var(--status-orange)' }}>
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                {zh
                  ? '电脑端刚刚修改过这篇文档。为避免覆盖丢失内容，请选择处理方式：'
                  : 'This document was updated on desktop. Choose how to proceed:'}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setActiveDoc(conflictDiskDoc);
                  setDraftContent(conflictDiskDoc.content);
                  setConflictDiskDoc(null);
                  onToast(zh ? '已加载电脑端最新版本' : 'Loaded latest desktop version', 'ok');
                }}
                className="px-3 py-1.5 rounded-[8px] text-[12px] font-semibold"
                style={{ background: 'var(--bg-card)', color: 'var(--text-1)' }}
              >
                {zh ? '加载电脑最新' : 'Load Desktop'}
              </button>
              <button
                type="button"
                onClick={() => void handleSaveDoc(true)}
                className="px-3 py-1.5 rounded-[8px] text-[12px] font-semibold"
                style={{ background: 'var(--status-red)', color: '#ffffff' }}
              >
                {zh ? '强制覆盖保存' : 'Overwrite'}
              </button>
            </div>
          </div>
        )}

        {/* Document Body（源码为深色仪表面板，阅读为 16px 纸面） */}
        {editing && editTab === 'source' ? (
          <textarea
            ref={textareaRef}
            value={draftContent}
            onChange={(e) => setDraftContent(e.target.value)}
            placeholder={zh ? '开始书写 Markdown…' : 'Write Markdown…'}
            className="flex-1 w-full p-4 pb-28 text-[14.5px] leading-relaxed font-mono resize-none outline-none"
            style={{
              background: 'var(--code-card-bg)',
              color: '#e3e8eb',
              caretColor: 'var(--accent)',
            }}
          />
        ) : (
          <div className="flex-1 overflow-y-auto m-scroll px-3 py-3 pb-28">
            <div
              className="rounded-[14px] px-4 py-4"
              style={{
                background: 'var(--paper-edit)',
                border: '0.5px solid var(--line)',
              }}
            >
              <div
                ref={readProseRef}
                className="m-md-prose"
                onClick={(e) => void handleReadAreaClick(e)}
                dangerouslySetInnerHTML={{ __html: renderedReadHtml }}
              />
            </div>
          </div>
        )}

        {promptDialog}
      </div>
    );
  }

  // Directory & Search View
  return (
    <div className="h-full flex flex-col">
      {/* Search + Quick Actions */}
      <div className="px-4 pt-2.5 pb-2 space-y-2.5 shrink-0">
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search
              className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2"
              style={{ color: 'var(--text-3)' }}
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={zh ? '全文搜索知识库文档…' : 'Search knowledge base…'}
              className="ap-input w-full pl-9 pr-8 py-2 text-[13.5px]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2"
                style={{ color: 'var(--text-3)' }}
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              setPromptValue('');
              setPromptModal({ kind: 'new-folder', initialValue: '' });
            }}
            className="p-2.5 rounded-[10px] shrink-0"
            style={{ background: 'var(--bg-card)', border: '1px solid var(--hairline-soft)', color: 'var(--text-2)' }}
            title={zh ? '新建文件夹' : 'New Folder'}
          >
            <FolderPlus className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              setPromptValue('');
              setPromptModal({ kind: 'new-doc', initialValue: '' });
            }}
            className="ap-btn-primary p-2.5 rounded-[10px] shrink-0"
            title={zh ? '新建文档' : 'New Document'}
          >
            <FilePlus2 className="w-4 h-4" />
          </button>
        </div>

        {/* Breadcrumbs */}
        {!searchHits && (
          <div className="flex items-center gap-1 overflow-x-auto text-[12.5px]">
            <button
              type="button"
              onClick={() => setCurrentDir('')}
              className="px-2 py-0.5 rounded-[6px] font-medium shrink-0"
              style={{
                background: currentDir === '' ? 'var(--accent-soft)' : 'transparent',
                color: currentDir === '' ? 'var(--accent)' : 'var(--text-2)',
              }}
            >
              {zh ? '根目录' : 'Docs'}
            </button>
            {breadcrumbs.map((b, idx) => {
              const last = idx === breadcrumbs.length - 1;
              return (
                <div key={b.relPath} className="flex items-center gap-1 shrink-0">
                  <ChevronRight className="w-3.5 h-3.5" style={{ color: 'var(--text-4)' }} />
                  <button
                    type="button"
                    onClick={() => setCurrentDir(b.relPath)}
                    className="px-2 py-0.5 rounded-[6px] font-medium"
                    style={{
                      background: last ? 'var(--accent-soft)' : 'transparent',
                      color: last ? 'var(--accent)' : 'var(--text-2)',
                    }}
                  >
                    {b.name}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Tree / Search List */}
      <div className="flex-1 overflow-y-auto m-scroll px-4 pb-28 space-y-2">
        {(() => {
          if (loadingDoc) {
            return (
              <div className="py-16 flex items-center justify-center">
                <Loader2 className="w-6 h-6 animate-spin" style={{ color: 'var(--accent)' }} />
              </div>
            );
          }
          if (searchHits !== null) {
            if (searching) {
              return (
                <div className="py-12 text-center text-[13px]" style={{ color: 'var(--text-3)' }}>
                  {zh ? '搜索中…' : 'Searching…'}
                </div>
              );
            }
            if (searchHits.length === 0) {
              return (
                <div className="py-12 text-center text-[13px]" style={{ color: 'var(--text-3)' }}>
                  {zh ? '未找到匹配文档' : 'No matching documents'}
                </div>
              );
            }
            return searchHits.map((hit) => (
              <button
                key={hit.relPath}
                type="button"
                onClick={() => void openDocument(hit.relPath, false)}
                className="w-full text-left ap-card px-3.5 py-2.5 space-y-1"
              >
                <div className="text-[14px] font-semibold truncate" style={{ color: 'var(--text-1)' }}>
                  {stripMdExtension(hit.name)}
                </div>
                <div className="text-[11.5px] truncate" style={{ color: 'var(--text-3)' }}>
                  {hit.relPath}
                </div>
                {hit.snippet && (
                  <div className="text-[12.5px] line-clamp-2" style={{ color: 'var(--text-2)' }}>
                    {hit.snippet}
                  </div>
                )}
              </button>
            ));
          }
          if (visibleEntries.length === 0) {
            return (
              <div className="py-16 text-center text-[13.5px]" style={{ color: 'var(--text-3)' }}>
                {zh ? '该目录下暂无文档，点右上角新建吧' : 'Empty folder — tap + above to create a doc'}
              </div>
            );
          }
          return visibleEntries.map((entry) => {
            const menuOpen = entryMenuPath === entry.relPath;
            const entryDisplayName = entry.isDir ? entry.name : stripMdExtension(entry.name);
            return (
              <div
                key={entry.relPath}
                className="ap-card px-3.5 py-3 flex items-center gap-2.5 relative"
              >
                <button
                  type="button"
                  onClick={() => {
                    setEntryMenuPath(null);
                    if (entry.isDir) {
                      setCurrentDir(entry.relPath);
                    } else {
                      void openDocument(entry.relPath, false);
                    }
                  }}
                  className="flex-1 min-w-0 flex items-center gap-3 text-left"
                >
                  {entry.isDir ? (
                    <Folder className="w-5 h-5 shrink-0" style={{ color: 'var(--accent)' }} />
                  ) : (
                    <FileText className="w-5 h-5 shrink-0" style={{ color: 'var(--text-2)' }} />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="text-[14.5px] font-medium truncate" style={{ color: 'var(--text-1)' }}>
                      {entryDisplayName}
                    </div>
                    <div className="text-[11.5px] ap-din" style={{ color: 'var(--text-3)' }}>
                      {formatUpdated(entry.updatedAt)}
                    </div>
                  </div>
                  {entry.isDir && <ChevronRight className="w-4 h-4 shrink-0" style={{ color: 'var(--text-4)' }} />}
                </button>
                <button
                  type="button"
                  onClick={() => setEntryMenuPath(menuOpen ? null : entry.relPath)}
                  className="p-2 rounded-[8px] shrink-0"
                  style={{
                    background: menuOpen ? 'var(--bg-subtle)' : 'transparent',
                    color: 'var(--text-3)',
                  }}
                  aria-label={zh ? '更多操作' : 'More actions'}
                >
                  <MoreHorizontal className="w-4 h-4" />
                </button>

                {menuOpen && (
                  <>
                    <div
                      className="fixed inset-0 z-30"
                      onClick={() => setEntryMenuPath(null)}
                    />
                    <div className="absolute right-3 top-12 z-40 w-[148px] rounded-[12px] py-1.5 ap-lg ap-lg-thick">
                      <button
                        type="button"
                        onClick={() => {
                          setEntryMenuPath(null);
                          setPromptValue(entryDisplayName);
                          setPromptModal({
                            kind: 'rename',
                            initialValue: entryDisplayName,
                            targetRelPath: entry.relPath,
                            isDir: entry.isDir,
                          });
                        }}
                        className="w-full px-3.5 py-2.5 text-left text-[13.5px] flex items-center gap-2.5"
                        style={{ color: 'var(--text-1)' }}
                      >
                        <Pencil className="w-4 h-4 shrink-0" style={{ color: 'var(--text-2)' }} />
                        {zh ? '重命名' : 'Rename'}
                      </button>
                      <div className="my-1" style={{ borderTop: '1px solid var(--hairline-soft)' }} />
                      <button
                        type="button"
                        onClick={() => {
                          setEntryMenuPath(null);
                          void handleDeleteEntry(entry.relPath, entry.isDir);
                        }}
                        className="w-full px-3.5 py-2.5 text-left text-[13.5px] flex items-center gap-2.5"
                        style={{ color: 'var(--status-red)' }}
                      >
                        <Trash2 className="w-4 h-4 shrink-0" />
                        {zh ? '删除' : 'Delete'}
                      </button>
                    </div>
                  </>
                )}
              </div>
            );
          });
        })()}
      </div>

      {/* Create / Rename Dialog */}
      {promptDialog}
    </div>
  );
}
