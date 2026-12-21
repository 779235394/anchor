import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { LogicalSize, PhysicalPosition, PhysicalSize } from '@tauri-apps/api/dpi';
import { Copy, Download, Eye, Maximize2, X } from 'lucide-react';
import {
  PIN_OPACITY_PRESETS,
  clampPinScale,
  computeProportionalPinSize,
  lockAspectRatioResize,
  type ScreenPinMeta,
} from '@/domain/screenshot';
import type { Lang } from '@/domain/types';
import { applyPoeticAppearanceToRoot } from '@/domain/poeticThemes';
import { clipboardApi } from '@/services/clipboard';
import { screenshotApi } from '@/services/screenshot';
import { isMacPlatform, isTauriRuntime, storageApi } from '@/services/storage';

interface Props {
  pinId: string;
}

export const ScreenshotPinWindow: React.FC<Props> = ({ pinId }) => {
  const [meta, setMeta] = useState<ScreenPinMeta | null>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [scale, setScale] = useState(1.0);
  const [opacity, setOpacity] = useState(1.0);
  const [zoomHud, setZoomHud] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);
  const [lang, setLang] = useState<Lang>('zh');

  const baseSizeRef = useRef<{ w: number; h: number }>({ w: 320, h: 240 });
  const lastSizeRef = useRef<{ w: number; h: number }>({ w: 320, h: 240 });
  const resizingProgrammaticallyRef = useRef(false);
  const resizeTimerRef = useRef<number | null>(null);
  const scaleRef = useRef(1.0);
  const pendingScaleRef = useRef<number | null>(null);
  const scaleWorkerRunningRef = useRef(false);
  const scaleGuardTimerRef = useRef<number | null>(null);
  const hudTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const menuActionHandlerRef = useRef<(action: string) => void>(() => {});
  const isMac = isMacPlatform();
  const isEn = lang === 'en';

  const showHud = useCallback((text: string) => {
    setZoomHud(text);
    if (hudTimerRef.current) window.clearTimeout(hudTimerRef.current);
    hudTimerRef.current = window.setTimeout(() => setZoomHud(null), 900);
  }, []);

  const showToast = useCallback((text: string) => {
    setToast(text);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 1600);
  }, []);

  useEffect(() => {
    document.documentElement.classList.add('ap-transparent-root');
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';

    let disposed = false;
    let urlToRevoke: string | null = null;
    let unlistenPrefs: (() => void) | null = null;
    let unlistenResized: (() => void) | null = null;
    let unlistenMenuAction: (() => void) | null = null;

    const syncPinTheme = (
      theme: 'system' | 'light' | 'dark',
      uiAccent?: string,
      uiSkin?: string,
    ) => {
      applyPoeticAppearanceToRoot(document.documentElement, {
        uiSkin,
        theme,
        uiAccent,
      });
    };

    storageApi.getAppConfig().then((cfg) => {
      if (!disposed) {
        setLang(cfg.lang);
        syncPinTheme(cfg.theme, cfg.uiAccent, cfg.uiSkin);
      }
    });
    clipboardApi.onPrefsChanged((p) => {
      if (!disposed) {
        setLang(p.lang);
        syncPinTheme(p.theme, p.uiAccent, p.uiSkin);
      }
    }).then((fn) => {
      unlistenPrefs = fn;
    });
    screenshotApi
      .onPinMenuAction((action) => {
        if (!disposed) menuActionHandlerRef.current(action);
      })
      .then((fn) => {
        unlistenMenuAction = fn;
      });

    Promise.all([
      screenshotApi.getPinMeta(pinId),
      screenshotApi.readPinImageBlobUrl(pinId),
    ]).then(([loadedMeta, url]) => {
      if (disposed) {
        if (url) URL.revokeObjectURL(url);
        return;
      }
      if (loadedMeta) {
        setMeta(loadedMeta);
        baseSizeRef.current = {
          w: loadedMeta.logicalWidth,
          h: loadedMeta.logicalHeight,
        };
        lastSizeRef.current = {
          w: loadedMeta.logicalWidth,
          h: loadedMeta.logicalHeight,
        };
        setOpacity(loadedMeta.opacity);
      }
      if (url) {
        urlToRevoke = url;
        setImageUrl(url);
      }
    });

    // Keep zoom indicator in sync when user drags window corners/edges, and enforce
    // strict aspect ratio on platforms without native NSWindow.setContentAspectRatio.
    const win = getCurrentWebviewWindow();
    win
      .onResized(({ payload }) => {
        if (disposed || resizingProgrammaticallyRef.current) return;
        void win.scaleFactor().then((sf) => {
          if (disposed || resizingProgrammaticallyRef.current) return;
          const curW = Math.max(1, payload.width / sf);
          const curH = Math.max(1, payload.height / sf);
          const baseW = Math.max(1, baseSizeRef.current.w);
          const baseH = Math.max(1, baseSizeRef.current.h);
          const aspect = baseW / baseH;

          if (!isMac && Math.abs(curW / curH - aspect) > 0.015) {
            if (resizeTimerRef.current) window.clearTimeout(resizeTimerRef.current);
            resizeTimerRef.current = window.setTimeout(() => {
              const locked = lockAspectRatioResize(
                curW,
                curH,
                lastSizeRef.current.w,
                lastSizeRef.current.h,
                aspect,
              );
              const nextScale = clampPinScale(locked.width / baseW);
              lastSizeRef.current = { w: locked.width, h: locked.height };
              scaleRef.current = nextScale;
              setScale(nextScale);
              resizingProgrammaticallyRef.current = true;
              void win.setSize(new LogicalSize(locked.width, locked.height)).finally(() => {
                window.setTimeout(() => {
                  resizingProgrammaticallyRef.current = false;
                }, 60);
              });
            }, 16);
            return;
          }

          lastSizeRef.current = { w: curW, h: curH };
          const nextScale = clampPinScale(curW / baseW);
          if (Math.abs(nextScale - scaleRef.current) >= 0.01) {
            scaleRef.current = nextScale;
            setScale(nextScale);
          }
        });
      })
      .then((fn) => {
        unlistenResized = fn;
      })
      .catch(() => {});

    return () => {
      disposed = true;
      unlistenPrefs?.();
      unlistenResized?.();
      unlistenMenuAction?.();
      if (resizeTimerRef.current) window.clearTimeout(resizeTimerRef.current);
      if (scaleGuardTimerRef.current) window.clearTimeout(scaleGuardTimerRef.current);
      if (urlToRevoke) URL.revokeObjectURL(urlToRevoke);
    };
  }, [pinId, isMac]);

  /** 串行合批缩放贴图窗口，并以物理像素计算中心锚点消除高频滚轮并发飞跳与异缩放多屏偏移 */
  const applyScale = useCallback(
    async (nextRaw: number) => {
      const target = computeProportionalPinSize(
        baseSizeRef.current.w,
        baseSizeRef.current.h,
        nextRaw,
      );
      if (Math.abs(target.scale - scaleRef.current) < 0.005 && pendingScaleRef.current === null) {
        return;
      }
      pendingScaleRef.current = target.scale;
      scaleRef.current = target.scale;
      setScale(target.scale);
      showHud(`${Math.round(target.scale * 100)}%`);

      if (scaleWorkerRunningRef.current) {
        return;
      }
      scaleWorkerRunningRef.current = true;
      resizingProgrammaticallyRef.current = true;
      if (scaleGuardTimerRef.current) {
        window.clearTimeout(scaleGuardTimerRef.current);
        scaleGuardTimerRef.current = null;
      }

      try {
        const win = getCurrentWebviewWindow();
        while (pendingScaleRef.current !== null) {
          const desiredScale = pendingScaleRef.current;
          pendingScaleRef.current = null;
          const stepTarget = computeProportionalPinSize(
            baseSizeRef.current.w,
            baseSizeRef.current.h,
            desiredScale,
          );
          const sf = await win.scaleFactor();
          const oldPos = await win.outerPosition();
          const oldSize = await win.innerSize();
          const newPhysW = Math.max(1, Math.round(stepTarget.width * sf));
          const newPhysH = Math.max(1, Math.round(stepTarget.height * sf));
          const newPhysX = Math.round(oldPos.x + (oldSize.width - newPhysW) / 2);
          const newPhysY = Math.round(oldPos.y + (oldSize.height - newPhysH) / 2);
          lastSizeRef.current = { w: stepTarget.width, h: stepTarget.height };
          await win.setSize(new PhysicalSize(newPhysW, newPhysH));
          await win.setPosition(new PhysicalPosition(newPhysX, newPhysY));
        }
      } catch {
        // ignore if window closing
      } finally {
        scaleWorkerRunningRef.current = false;
        if (scaleGuardTimerRef.current) {
          window.clearTimeout(scaleGuardTimerRef.current);
        }
        scaleGuardTimerRef.current = window.setTimeout(() => {
          scaleGuardTimerRef.current = null;
          if (!scaleWorkerRunningRef.current) {
            resizingProgrammaticallyRef.current = false;
          }
        }, 80);
      }
    },
    [showHud],
  );

  const handleClose = useCallback(async () => {
    await screenshotApi.closePinWindow(pinId);
  }, [pinId]);

  const handleCopy = useCallback(async () => {
    setMenuPos(null);
    await screenshotApi.copyPinImage(pinId);
    showToast(isEn ? 'Copied to clipboard' : '已复制到剪贴板');
  }, [pinId, isEn, showToast]);

  const handleSave = useCallback(async () => {
    setMenuPos(null);
    const saved = await screenshotApi.savePinImage(pinId);
    if (saved) showToast(isEn ? 'Saved PNG' : '已保存 PNG');
  }, [pinId, isEn, showToast]);

  const handleSelectOpacity = useCallback(
    async (next: number) => {
      setMenuPos(null);
      const applied = await screenshotApi.setPinOpacity(pinId, next);
      setOpacity(applied);
      showHud(`${Math.round(applied * 100)}%`);
    },
    [pinId, showHud],
  );

  const handleCycleOpacity = useCallback(() => {
    const idx = PIN_OPACITY_PRESETS.findIndex((p) => Math.abs(p - opacity) < 0.05);
    const next = PIN_OPACITY_PRESETS[(idx + 1) % PIN_OPACITY_PRESETS.length];
    void handleSelectOpacity(next);
  }, [opacity, handleSelectOpacity]);

  /** 响应原生右键菜单下发的贴图动作 */
  menuActionHandlerRef.current = (action: string) => {
    if (action === 'copy') {
      void handleCopy();
    } else if (action === 'save') {
      void handleSave();
    } else if (action === 'reset-scale') {
      void applyScale(1.0);
    } else if (action === 'close') {
      void handleClose();
    } else if (action.startsWith('opacity:')) {
      const parsed = Number.parseFloat(action.slice('opacity:'.length));
      if (Number.isFinite(parsed)) {
        void handleSelectOpacity(parsed);
      }
    }
  };

  // Esc closes pin window; +/- zooms; 0 resets to 1:1
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (menuPos) setMenuPos(null);
        else void handleClose();
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        void applyScale(scaleRef.current + 0.12);
      } else if (e.key === '-') {
        e.preventDefault();
        void applyScale(scaleRef.current - 0.12);
      } else if (e.key === '0') {
        e.preventDefault();
        void applyScale(1.0);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [menuPos, handleClose, applyScale]);

  return (
    <div
      onMouseDown={(e) => {
        if (e.button !== 0) return;
        const target = e.target as HTMLElement;
        if (target.closest('[data-pin-ui]')) return;
        setMenuPos(null);
        void getCurrentWebviewWindow().startDragging();
      }}
      onDoubleClick={(e) => {
        const target = e.target as HTMLElement;
        if (target.closest('[data-pin-ui]')) return;
        void handleClose();
      }}
      onWheel={(e) => {
        e.preventDefault();
        const step = e.deltaY < 0 ? 0.1 : -0.1;
        void applyScale(scaleRef.current + step);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        if (isTauriRuntime()) {
          setMenuPos(null);
          void screenshotApi.showPinContextMenu(pinId, opacity, lang).catch(() => {
            setMenuPos({
              x: Math.min(e.clientX, Math.max(8, window.innerWidth - 156)),
              y: Math.min(e.clientY, Math.max(8, window.innerHeight - 190)),
            });
          });
          return;
        }
        setMenuPos({
          x: Math.min(e.clientX, Math.max(8, window.innerWidth - 156)),
          y: Math.min(e.clientY, Math.max(8, window.innerHeight - 190)),
        });
      }}
      className="group relative w-screen h-screen overflow-hidden select-none rounded-lg"
      style={{
        opacity: isMac ? 1 : opacity,
        boxShadow: '0 10px 28px rgba(0, 0, 0, 0.32)',
        background: 'transparent',
        cursor: 'grab',
      }}
    >
      {imageUrl && (
        <img
          src={imageUrl}
          alt={meta ? `${meta.imageWidth}×${meta.imageHeight}` : 'Screen Pin'}
          className="w-full h-full object-contain block pointer-events-none"
          draggable={false}
        />
      )}

      {/* Non-intrusive inset border ring so 1.5px frame never skews image aspect ratio */}
      <div
        className="pointer-events-none absolute inset-0 rounded-lg"
        style={{ boxShadow: 'inset 0 0 0 1.5px color-mix(in srgb, var(--accent) 68%, transparent)' }}
      />

      {/* Hover Quick Toolbar（G2 悬浮控件玻璃） */}
      <div
        data-pin-ui
        className="opacity-0 group-hover:opacity-100 transition-opacity duration-150 absolute top-2 right-2 flex items-center gap-0.5 px-2 py-1 rounded-full ap-lg ap-lg-lens"
        style={{ color: 'var(--text-1)', boxShadow: 'var(--shadow-float)' }}
      >
        <button
          type="button"
          title={isEn ? 'Copy' : '复制图片'}
          onClick={() => void handleCopy()}
          className="p-1 rounded-full hover:bg-[var(--bg-subtle-hover)] cursor-pointer"
        >
          <Copy className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title={isEn ? 'Save PNG' : '另存为 PNG'}
          onClick={() => void handleSave()}
          className="p-1 rounded-full hover:bg-[var(--bg-subtle-hover)] cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title={isEn ? 'Cycle Opacity' : '切换透明度'}
          onClick={handleCycleOpacity}
          className="p-1 rounded-full hover:bg-[var(--bg-subtle-hover)] cursor-pointer"
        >
          <Eye className="w-3.5 h-3.5" />
        </button>
        {Math.abs(scale - 1) > 0.02 && (
          <button
            type="button"
            title={isEn ? 'Reset 1:1' : '恢复 1:1'}
            onClick={() => void applyScale(1.0)}
            className="p-1 rounded-full hover:bg-[var(--bg-subtle-hover)] cursor-pointer"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
        )}
        <button
          type="button"
          title={isEn ? 'Close (Esc / Double-click)' : '关闭贴图 (Esc / 双击)'}
          onClick={() => void handleClose()}
          className="p-1 rounded-full hover:bg-[var(--status-red-soft)] cursor-pointer"
          style={{ color: 'var(--status-red)' }}
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Transient Zoom / Opacity Pill */}
      {zoomHud && (
        <div
          className="pointer-events-none absolute bottom-2 left-2 px-2.5 py-0.5 rounded-[8px] text-[11px] ap-din font-semibold"
          style={{ background: 'var(--toast-bg)', color: 'var(--toast-fg)', boxShadow: 'var(--shadow-float)' }}
        >
          {zoomHud}
        </div>
      )}

      {toast && (
        <div
          className="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 px-3 py-1 rounded-[10px] text-[11px] font-medium"
          style={{ background: 'var(--toast-bg)', color: 'var(--toast-fg)', boxShadow: 'var(--shadow-float)' }}
        >
          {toast}
        </div>
      )}

      {/* Right-Click Context Menu */}
      {menuPos && (
        <div
          data-pin-ui
          className="fixed z-50 w-36 py-1 rounded-[12px] ap-lg ap-lg-thick text-xs"
          style={{ left: menuPos.x, top: menuPos.y, color: 'var(--text-1)', boxShadow: 'var(--shadow-modal)' }}
        >
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="w-full px-3 py-1.5 text-left hover:bg-white/12 cursor-pointer"
          >
            {isEn ? 'Copy Image' : '复制图片'}
          </button>
          <button
            type="button"
            onClick={() => void handleSave()}
            className="w-full px-3 py-1.5 text-left hover:bg-white/12 cursor-pointer"
          >
            {isEn ? 'Save as PNG' : '另存为 PNG'}
          </button>
          <button
            type="button"
            onClick={() => {
              setMenuPos(null);
              void applyScale(1.0);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-white/12 cursor-pointer"
          >
            {isEn ? 'Reset 1:1' : '复位 1:1 比例'}
          </button>
          <div className="my-1 h-px bg-white/12" />
          <div className="px-3 py-1 flex items-center justify-between gap-1">
            {PIN_OPACITY_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => void handleSelectOpacity(preset)}
                className="px-1 py-0.5 rounded text-[10px] ap-din cursor-pointer"
                style={{
                  background:
                    Math.abs(opacity - preset) < 0.05 ? 'var(--accent)' : 'var(--bg-subtle)',
                  color:
                    Math.abs(opacity - preset) < 0.05 ? 'var(--accent-ink)' : 'var(--text-2)',
                }}
              >
                {Math.round(preset * 100)}%
              </button>
            ))}
          </div>
          <div className="my-1 h-px bg-white/12" />
          <button
            type="button"
            onClick={() => void handleClose()}
            className="w-full px-3 py-1.5 text-left text-rose-400 hover:bg-rose-500/15 cursor-pointer"
          >
            {isEn ? 'Close Pin' : '关闭贴图'}
          </button>
        </div>
      )}
    </div>
  );
};
