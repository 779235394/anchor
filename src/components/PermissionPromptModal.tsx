import React, { useEffect, useState } from 'react';
import { relaunch } from '@tauri-apps/plugin-process';
import { ExternalLink, RotateCw, ShieldAlert, X } from 'lucide-react';
import { clipboardApi } from '@/services/clipboard';
import { useWorkbenchStore } from '@/store/workbenchStore';

export const PermissionPromptModal: React.FC = () => {
  const lang = useWorkbenchStore((s) => s.config.lang);
  const flushPendingWrites = useWorkbenchStore((s) => s.flushPendingWrites);
  const [kind, setKind] = useState<'screen' | 'accessibility' | null>(null);
  const [relaunching, setRelaunching] = useState(false);

  const zh = lang === 'zh';

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    clipboardApi.onPermissionRequired((payload) => {
      if (!disposed) setKind(payload.kind);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  if (!kind) return null;

  const isScreen = kind === 'screen';

  const handleRelaunch = async () => {
    setRelaunching(true);
    try {
      await flushPendingWrites();
      await relaunch();
    } catch {
      setRelaunching(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(15, 23, 42, 0.44)', backdropFilter: 'blur(8px)' }}
    >
      <div className="ap-card w-full max-w-[440px] p-5 space-y-4 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div
              className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0"
              style={{ background: 'var(--status-orange-soft)', color: 'var(--status-orange)' }}
            >
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-[15px] font-semibold">
                {isScreen
                  ? zh
                    ? '需要 macOS「屏幕录制」权限'
                    : 'macOS Screen Recording Required'
                  : zh
                    ? '需要 macOS「辅助功能」权限'
                    : 'macOS Accessibility Permission Required'}
              </h3>
              <p className="text-[12px]" style={{ color: 'var(--text-3)' }}>
                {isScreen
                  ? zh
                    ? '用于捕获当前屏幕画面进行框选标注与屏幕贴图'
                    : 'Needed to capture screen frames for selection, annotation & screen pins'
                  : zh
                    ? '用于点击剪贴板卡片后自动粘贴到原焦点应用'
                    : 'Needed to automatically paste selected clipboard items into your active app'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setKind(null)}
            className="p-1 rounded-lg hover:opacity-75 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div
          className="rounded-xl p-3 text-[12.5px] leading-relaxed space-y-1"
          style={{
            background: 'var(--bg-subtle)',
            border: '1px solid var(--hairline-soft)',
            color: 'var(--text-2)',
          }}
        >
          <p>
            {isScreen
              ? zh
                ? '1. 点击下方「打开屏幕录制设置」，在列表中直接勾选 Anchor 开关；'
                : '1. Click "Open Privacy Settings" below and enable the toggle next to Anchor;'
              : zh
                ? '1. 点击下方「打开辅助功能设置」，在列表中直接勾选 Anchor 开关；'
                : '1. Click "Open Privacy Settings" below and enable Anchor in Accessibility;'}
          </p>
          <p>
            {isScreen
              ? zh
                ? '2. 首次开启屏幕录制后，点击「重启 Anchor 生效」即可立即使用全部截图功能。'
                : '2. After enabling Screen Recording, click "Relaunch Anchor" for macOS to apply it.'
              : zh
                ? '2. 勾选后无需重启，下次点击剪贴板卡片即可直接粘贴。'
                : '2. No restart needed — auto-paste works immediately once enabled.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => setKind(null)}
            className="ap-btn ap-btn-sm"
          >
            {zh ? '稍后再说' : 'Later'}
          </button>
          <button
            type="button"
            onClick={() => void clipboardApi.openMacosPrivacySettings(kind)}
            className="ap-btn ap-btn-primary ap-btn-sm"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            {isScreen
              ? zh
                ? '打开屏幕录制设置'
                : 'Open Screen Recording'
              : zh
                ? '打开辅助功能设置'
                : 'Open Accessibility'}
          </button>
          {isScreen && (
            <button
              type="button"
              disabled={relaunching}
              onClick={() => void handleRelaunch()}
              className="ap-btn ap-btn-sm"
            >
              <RotateCw className={`w-3.5 h-3.5 ${relaunching ? 'animate-spin' : ''}`} />
              {zh ? '重启 Anchor 生效' : 'Relaunch Anchor'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
