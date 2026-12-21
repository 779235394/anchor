import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Copy,
  FileCode2,
  FileText,
  Image as ImageIcon,
  Loader2,
  Palette,
  Sparkles,
  X,
} from 'lucide-react';
import type { AccentColor, Lang, PoeticSkinId } from '@/domain/types';
import {
  POETIC_THEMES,
  getPoeticThemePreset,
} from '@/domain/poeticThemes';
import {
  buildEnhancedDocHtml,
  resolveExportSkinAndPolarity,
  type ExportPngLayout,
} from '@/domain/docExport';
import { resolveCurrentThemeMode } from '@/services/mermaidRender';
import { getDict } from '@/i18n';
import { useDialogA11y } from '@/hooks/useDialogA11y';
import { PoeticThemeThumbnail } from '@/components/PoeticThemeThumbnail';
import { SegmentedControl } from '@/components/SegmentedControl';

export interface DocThemeExportModalProps {
  open: boolean;
  title: string;
  markdown: string;
  lang: Lang;
  globalSkin: PoeticSkinId;
  globalAccent: AccentColor;
  resolveDocImages: (md: string) => Promise<Record<string, string>>;
  onApplyGlobalSkin: (skin: PoeticSkinId) => void;
  onExportPdf: (skin: PoeticSkinId, polarity: 'light' | 'dark') => Promise<void>;
  onExportHtml: (skin: PoeticSkinId, polarity: 'light' | 'dark') => Promise<void>;
  onExportPng: (
    skin: PoeticSkinId,
    polarity: 'light' | 'dark',
    layout: ExportPngLayout,
  ) => Promise<void>;
  onCopyRichText: (skin: PoeticSkinId, polarity: 'light' | 'dark') => Promise<void>;
  onClose: () => void;
}

type ExportActionKey = 'rich' | 'png' | 'pdf' | 'html' | null;

/**
 * 知识库统一「排版与导出预览」懒加载模态窗（D4）：
 * 默认跟随全局诗境，支持在不改动全局主题的前提下临时切任意诗境实时预览，
 * 并输出桌面/手机双画幅高清长图、带诗境底色矢量 PDF、独立 HTML 与高兼容公众号内联富文本。
 */
export function DocThemeExportModal({
  open,
  title,
  markdown,
  lang,
  globalSkin,
  globalAccent,
  resolveDocImages,
  onApplyGlobalSkin,
  onExportPdf,
  onExportHtml,
  onExportPng,
  onCopyRichText,
  onClose,
}: DocThemeExportModalProps) {
  const t = getDict(lang);
  const zh = lang !== 'en';

  const [exportSkin, setExportSkin] = useState<PoeticSkinId>(globalSkin);
  const [nauticalPolarity, setNauticalPolarity] = useState<'light' | 'dark'>(() =>
    resolveCurrentThemeMode(),
  );
  const [layout, setLayout] = useState<ExportPngLayout>('desktop');
  const [resolvedImages, setResolvedImages] = useState<Record<string, string>>({});
  const [imagesReady, setImagesReady] = useState(false);
  const [previewHtml, setPreviewHtml] = useState<string>('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<ExportActionKey>(null);

  useDialogA11y(open, onClose);

  // 每次打开弹窗时同步默认选中当前全局诗境与实时明暗极性
  useEffect(() => {
    if (!open) return;
    setExportSkin(globalSkin);
    setNauticalPolarity(resolveCurrentThemeMode());
  }, [open, globalSkin]);

  // 预解析当前文档所有本地/外部根图片；就绪前暂停首帧渲染，避免打开弹窗先闪破图或旧文档残影
  useEffect(() => {
    if (!open) {
      setImagesReady(false);
      setPreviewHtml('');
      return;
    }
    let cancelled = false;
    setImagesReady(false);
    setPreviewHtml('');
    setPreviewLoading(true);
    void resolveDocImages(markdown)
      .then((map) => {
        if (!cancelled) {
          setResolvedImages(map);
          setImagesReady(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setResolvedImages({});
          setImagesReady(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, markdown, resolveDocImages]);

  const { polarity: effectivePolarity } = resolveExportSkinAndPolarity(
    exportSkin,
    nauticalPolarity,
  );
  const activePreset = getPoeticThemePreset(exportSkin);

  // 实时生成与导出管线 100% 同源的独立 HTML 供隔离 iframe 预览（所见即所导）
  useEffect(() => {
    if (!open || !imagesReady) return;
    let cancelled = false;
    setPreviewLoading(true);
    void buildEnhancedDocHtml({
      title,
      markdown,
      imageDataMap: resolvedImages,
      theme: effectivePolarity,
      uiSkin: exportSkin,
      uiAccent: globalAccent,
      layout,
      lang,
      mode: 'html',
    })
      .then((html) => {
        if (!cancelled) {
          setPreviewHtml(html);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setPreviewLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    open,
    imagesReady,
    title,
    markdown,
    resolvedImages,
    effectivePolarity,
    exportSkin,
    globalAccent,
    layout,
    lang,
  ]);

  if (!open) return null;

  /** 包装单次导出操作并防止并发重复触发 */
  const runAction = async (kind: Exclude<ExportActionKey, null>, fn: () => Promise<void>) => {
    if (busyAction) return;
    setBusyAction(kind);
    try {
      await fn();
    } finally {
      setBusyAction(null);
    }
  };

  const isSameAsGlobal = exportSkin === globalSkin;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'var(--backdrop-mask)' }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t.docPublishPreviewTitle}
        className="w-full max-w-[960px] h-[86vh] max-h-[820px] rounded-[18px] overflow-hidden flex flex-col ap-lg ap-lg-thick"
        style={{ boxShadow: 'var(--shadow-modal)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶栏：标题、海月潮生浅深态切换、设为全局主题与关闭按钮 */}
        <header
          className="px-5 py-3 flex items-center justify-between gap-3 shrink-0"
          style={{ borderBottom: '0.5px solid var(--hairline)' }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Palette className="w-[18px] h-[18px] shrink-0" style={{ color: 'var(--accent)' }} />
            <div className="min-w-0">
              <div className="text-[14.5px] font-semibold truncate" style={{ color: 'var(--text-1)' }}>
                {t.docPublishPreviewTitle}
              </div>
              <div className="text-[11.5px] truncate" style={{ color: 'var(--text-3)' }}>
                {t.docPublishFooterHint}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {exportSkin === 'nautical' && (
              <SegmentedControl<'light' | 'dark'>
                size="sm"
                value={nauticalPolarity}
                onChange={setNauticalPolarity}
                options={[
                  { value: 'light', label: t.themeLight },
                  { value: 'dark', label: t.themeDark },
                ]}
              />
            )}

            {isSameAsGlobal ? (
              <span
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11.5px] font-medium"
                style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
              >
                <Check className="w-3 h-3" />
                {t.docPublishIsGlobal}
              </span>
            ) : (
              <button
                type="button"
                onClick={() => onApplyGlobalSkin(exportSkin)}
                className="ap-btn ap-btn-sm"
              >
                <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
                <span>{t.docPublishApplyGlobal}</span>
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label={t.close}
              className="w-8 h-8 rounded-[9px] inline-flex items-center justify-center hover:bg-[var(--hover)] ap-ease"
              style={{ color: 'var(--text-3)' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* 顶部横向 11 套诗境微缩卡片条 + 原诗题记 */}
        <section
          className="px-5 pt-3 pb-2.5 shrink-0 space-y-2"
          style={{
            background: 'var(--bg-subtle)',
            borderBottom: '0.5px solid var(--hairline)',
          }}
        >
          <div className="flex items-stretch gap-2 overflow-x-auto pb-1">
            {POETIC_THEMES.map((preset) => {
              const selected = preset.id === exportSkin;
              const label = zh ? preset.nameZh : preset.nameEn;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => setExportSkin(preset.id)}
                  className="shrink-0 w-[108px] rounded-[10px] p-1.5 text-left flex flex-col gap-1.5 ap-ease"
                  style={{
                    background: selected ? 'var(--bg-card)' : 'transparent',
                    border: selected
                      ? '1.5px solid var(--accent)'
                      : '1px solid var(--hairline-soft)',
                    boxShadow: selected ? '0 0 0 2.5px var(--accent-soft)' : 'none',
                  }}
                >
                  <PoeticThemeThumbnail preset={preset} compact />
                  <div className="flex items-center justify-between gap-1 px-0.5">
                    <span
                      className="text-[11.5px] font-semibold truncate"
                      style={{ color: selected ? 'var(--accent)' : 'var(--text-1)' }}
                    >
                      {label}
                    </span>
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ background: preset.accent }}
                    />
                  </div>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <span
              className="truncate"
              style={{
                color: 'var(--text-2)',
                fontFamily:
                  '"Songti SC", "STSong", "Noto Serif SC", "SimSun", Georgia, serif',
              }}
            >
              {zh ? activePreset.poemZh : activePreset.poemEn}
            </span>
            <span className="shrink-0 text-[11px]" style={{ color: 'var(--text-3)' }}>
              {zh ? activePreset.taglineZh : activePreset.taglineEn}
            </span>
          </div>
        </section>

        {/* 中部：隔离 iframe 实时成稿预览视口 */}
        <main
          className="flex-1 min-h-0 relative flex items-stretch justify-center overflow-hidden p-4"
          style={{
            background: effectivePolarity === 'dark' ? activePreset.canvasBgDark : activePreset.canvasBg,
          }}
        >
          {previewLoading && (
            <div
              className="absolute top-3 right-4 z-10 px-2.5 py-1 rounded-full inline-flex items-center gap-1.5 text-[11.5px] ap-glass-float"
              style={{ color: 'var(--text-2)' }}
            >
              <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: 'var(--accent)' }} />
              <span>{zh ? '更新预览…' : 'Updating preview…'}</span>
            </div>
          )}
          <div
            className="h-full transition-[width] duration-200 rounded-[12px] overflow-hidden"
            style={{
              width: layout === 'mobile' ? '520px' : '100%',
              maxWidth: '100%',
              border: '1px solid rgba(128, 128, 128, 0.22)',
              boxShadow: '0 8px 28px rgba(0, 0, 0, 0.12)',
              background:
                effectivePolarity === 'dark' ? activePreset.canvasBgDark : activePreset.canvasBg,
            }}
          >
            <iframe
              title={title}
              sandbox="allow-same-origin"
              srcDoc={previewHtml}
              className="w-full h-full border-0 block"
            />
          </div>
        </main>

        {/* 底部控制栏：左侧长图画幅切换 + 右侧四大导出动作 */}
        <footer
          className="px-5 py-3 flex flex-wrap items-center justify-between gap-3 shrink-0"
          style={{ borderTop: '0.5px solid var(--hairline)' }}
        >
          <div className="flex items-center gap-2">
            <SegmentedControl<ExportPngLayout>
              size="sm"
              value={layout}
              onChange={setLayout}
              options={[
                {
                  value: 'desktop',
                  label: `${t.docPublishLayoutDesktop} · 820px`,
                },
                {
                  value: 'mobile',
                  label: `${t.docPublishLayoutMobile} · 480px`,
                },
              ]}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                void runAction('rich', () => onCopyRichText(exportSkin, effectivePolarity))
              }
              className="ap-btn ap-btn-sm disabled:opacity-55"
            >
              {busyAction === 'rich' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{t.docPublishBtnRich}</span>
            </button>

            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                void runAction('html', () => onExportHtml(exportSkin, effectivePolarity))
              }
              className="ap-btn ap-btn-sm disabled:opacity-55"
            >
              {busyAction === 'html' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FileCode2 className="w-3.5 h-3.5" />
              )}
              <span>{t.docPublishBtnHtml}</span>
            </button>

            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                void runAction('pdf', () => onExportPdf(exportSkin, effectivePolarity))
              }
              className="ap-btn ap-btn-sm disabled:opacity-55"
            >
              {busyAction === 'pdf' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FileText className="w-3.5 h-3.5" />
              )}
              <span>{t.docPublishBtnPdf}</span>
            </button>

            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                void runAction('png', () => onExportPng(exportSkin, effectivePolarity, layout))
              }
              className="ap-btn ap-btn-primary ap-btn-sm disabled:opacity-55"
            >
              {busyAction === 'png' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ImageIcon className="w-3.5 h-3.5" />
              )}
              <span>{t.docPublishBtnPng}</span>
            </button>
          </div>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
