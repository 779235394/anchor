import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { relaunch } from '@tauri-apps/plugin-process';
import { ExternalLink, Loader2, RotateCw, ShieldAlert, X } from 'lucide-react';
import { clipboardApi } from '@/services/clipboard';
import { storageApi } from '@/services/storage';
import { flushRegisteredBeforeHooks, useWorkbenchStore } from '@/store/workbenchStore';
import { useDialogA11y } from '@/hooks/useDialogA11y';
import { ConfirmDialog } from '@/components/Dialogs';

export const PermissionPromptModal: React.FC = () => {
  const lang = useWorkbenchStore((s) => s.config.lang);
  const flushPendingWrites = useWorkbenchStore((s) => s.flushPendingWrites);
  const pushToast = useWorkbenchStore((s) => s.pushToast);
  const [kind, setKind] = useState<'screen' | 'accessibility' | null>(null);
  const [relaunching, setRelaunching] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [confirmScreenReset, setConfirmScreenReset] = useState(false);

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

  useDialogA11y(!!kind, () => setKind(null), { disableEscape: confirmScreenReset });

  if (!kind) return null;

  const isScreen = kind === 'screen';

  /** 重启应用使权限生效前执行前置刷盘、全窗便签刷盘与移动端停服 */
  const handleRelaunch = async () => {
    setRelaunching(true);
    try {
      await flushRegisteredBeforeHooks();
      await flushPendingWrites();
      try {
        await storageApi.flushAllWindows(false);
      } catch {
        // 忽略跨窗刷盘异常继续重启
      }
      if (useWorkbenchStore.getState().mobileStatus?.running) {
        try {
          await storageApi.stopMobileServer();
        } catch {
          // 忽略停服异常继续重启
        }
      }
      await relaunch();
    } catch {
      setRelaunching(false);
    }
  };

  /** 执行 macOS 旧版权限记录重置（前置全窗刷盘） */
  const executeResetStale = async () => {
    if (resetting) return;
    setResetting(true);
    try {
      await flushRegisteredBeforeHooks();
      await flushPendingWrites();
      try {
        await storageApi.flushAllWindows(false);
      } catch {
        // 忽略跨窗刷盘异常
      }
      await clipboardApi.resetMacosPermission(kind);
      if (isScreen) {
        pushToast(
          zh
            ? '已清除旧版屏幕录制记录，请打开系统设置重新开启 Anchor 后点击「重启 Anchor 生效」'
            : 'Cleared stale Screen Recording record. Re-enable Anchor in System Settings, then click "Relaunch Anchor".',
        );
      } else {
        pushToast(
          zh
            ? '已清除旧版辅助功能记录，请打开系统设置重新开启 Anchor'
            : 'Cleared stale Accessibility record. Re-enable Anchor in System Settings.',
        );
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err));
    } finally {
      setResetting(false);
    }
  };

  const handleResetStale = () => {
    if (resetting) return;
    if (isScreen) {
      setConfirmScreenReset(true);
      return;
    }
    void executeResetStale();
  };

  let modalTitle = '';
  let modalSub = '';
  let step1Text = '';
  let step3Text = '';
  let openSettingsBtnText = '';
  if (isScreen) {
    modalTitle = zh ? '需要 macOS「屏幕录制」权限' : 'macOS Screen Recording Required';
    modalSub = zh
      ? '用于捕获当前屏幕画面进行框选标注与屏幕贴图'
      : 'Needed to capture screen frames for selection, annotation & screen pins';
    step1Text = zh
      ? '1. 点击下方「打开屏幕录制设置」，在列表中勾选 Anchor 开关；'
      : '1. Click "Open Screen Recording" below and enable Anchor;';
    step3Text = zh
      ? '3. 开启屏幕录制后，点击「重启 Anchor 生效」即可立即使用全部截图功能。'
      : '3. After enabling Screen Recording, click "Relaunch Anchor" for macOS to apply it.';
    openSettingsBtnText = zh ? '打开屏幕录制设置' : 'Open Screen Recording';
  } else {
    modalTitle = zh ? '需要 macOS「辅助功能」权限' : 'macOS Accessibility Permission Required';
    modalSub = zh
      ? '用于点击剪贴板卡片后自动粘贴到原焦点应用'
      : 'Needed to automatically paste selected clipboard items into your active app';
    step1Text = zh
      ? '1. 点击下方「打开辅助功能设置」，在列表中勾选 Anchor 开关；'
      : '1. Click "Open Accessibility" below and enable Anchor;';
    step3Text = zh
      ? '3. 勾选后无需重启，下次点击剪贴板卡片即可直接粘贴。'
      : '3. No restart needed — auto-paste works immediately once enabled.';
    openSettingsBtnText = zh ? '打开辅助功能设置' : 'Open Accessibility';
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'var(--backdrop-mask)' }}
      onClick={() => setKind(null)}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="ap-lg ap-lg-thick rounded-[18px] w-full max-w-[440px] p-5 space-y-4"
        style={{ boxShadow: 'var(--shadow-modal)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div
              className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0"
              style={{ background: 'var(--status-orange-soft)', color: 'var(--status-orange)' }}
            >
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-[15px] font-semibold">{modalTitle}</h3>
              <p className="text-[12px]" style={{ color: 'var(--text-3)' }}>
                {modalSub}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label={zh ? '关闭' : 'Close'}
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
          <p>{step1Text}</p>
          <p>
            {zh
              ? '2. 若列表中 Anchor 开关已是开启状态却仍无效（如从旧签名版本升级），请先点击下方「重置旧记录」（或在系统设置中选中 Anchor 点「−」删除）后再重新开启；'
              : '2. If Anchor is already toggled ON yet still blocked (e.g. upgrading from an older ad-hoc build), click "Reset Stale" below (or remove Anchor with "−" in System Settings) before re-enabling;'}
          </p>
          <p>{step3Text}</p>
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
            disabled={resetting}
            onClick={handleResetStale}
            className="ap-btn ap-btn-sm"
          >
            {resetting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {zh ? '重置旧记录' : 'Reset Stale'}
          </button>
          <button
            type="button"
            onClick={() => void clipboardApi.openMacosPrivacySettings(kind)}
            className="ap-btn ap-btn-primary ap-btn-sm"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            {openSettingsBtnText}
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

      <ConfirmDialog
        open={confirmScreenReset}
        title={zh ? '确认重置「屏幕录制」权限记录？' : 'Reset Screen Recording Record?'}
        body={
          zh
            ? 'macOS 在重置屏幕录制权限时可能会立即终止当前应用进程。继续前会自动保存知识库与全部桌面便签草稿；若应用退出请重新打开并授权。'
            : 'macOS may immediately terminate the app when resetting Screen Recording permission. All drafts and sticky notes will be flushed first.'
        }
        confirmLabel={zh ? '保存并重置' : 'Save & Reset'}
        cancelLabel={zh ? '取消' : 'Cancel'}
        danger
        onConfirm={() => {
          setConfirmScreenReset(false);
          void executeResetStale();
        }}
        onCancel={() => setConfirmScreenReset(false)}
      />
    </div>,
    document.body,
  );
};
