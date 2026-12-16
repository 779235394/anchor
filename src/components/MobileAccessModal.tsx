import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import QRCode from 'qrcode';
import { useShallow } from 'zustand/react/shallow';
import {
  AlertTriangle,
  Check,
  Copy,
  Loader2,
  Power,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  X,
} from 'lucide-react';
import { formatPairingCountdown } from '@/domain/mobileSync';
import { getDict } from '@/i18n';
import { isTauriRuntime } from '@/services/storage';
import { useWorkbenchStore } from '@/store/workbenchStore';
import { useDialogA11y } from '@/hooks/useDialogA11y';
import { GlassSelect } from '@/components/GlassSelect';

/**
 * 独立隔离的配对码倒计时徽章子组件：仅自身每秒刷新倒计时文案，避免整棵扫码弹窗与 SVG 二维码每秒重绘。
 */
function PairingCountdownBadge({
  pairExpiresAt,
  lang,
  onExpired,
}: {
  pairExpiresAt: number | null;
  lang: 'zh' | 'en';
  onExpired: () => void;
}) {
  const [nowTick, setNowTick] = useState(() => Date.now());
  const onExpiredRef = useRef(onExpired);
  onExpiredRef.current = onExpired;
  const t = getDict(lang);

  useEffect(() => {
    if (!pairExpiresAt) return;
    setNowTick(Date.now());
    const id = setInterval(() => {
      const now = Date.now();
      setNowTick(now);
      if (now >= pairExpiresAt) {
        clearInterval(id);
        onExpiredRef.current();
      }
    }, 1000);
    return () => clearInterval(id);
  }, [pairExpiresAt]);

  return (
    <div
      className="inline-flex items-center gap-1.5 text-[12px] font-medium px-2.5 py-1 rounded-full whitespace-nowrap ap-din"
      style={{
        background: 'var(--accent-soft)',
        color: 'var(--accent)',
      }}
    >
      <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
      <span>{t.mobileQrCountdown(formatPairingCountdown(pairExpiresAt, nowTick))}</span>
    </div>
  );
}

function formatRelativeTime(ts: number, lang: 'zh' | 'en'): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return lang === 'zh' ? '刚刚' : 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return lang === 'zh' ? `${diffMin} 分钟前` : `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  return lang === 'zh' ? `${diffHr} 小时前` : `${diffHr}h ago`;
}

/** 根据服务开关与安全通道运行状态计算移动端状态徽章样式与文案 */
function resolveMobileStatusTone(
  running: boolean,
  tunnelState: string | undefined,
  t: ReturnType<typeof getDict>,
): { bg: string; color: string; label: string } {
  if (!running) {
    return { bg: 'var(--bg-subtle-hover)', color: 'var(--text-3)', label: t.mobileStatusOff };
  }
  if (tunnelState === 'starting') {
    return { bg: 'var(--status-orange-soft)', color: 'var(--status-orange)', label: t.mobileStatusStarting };
  }
  if (tunnelState === 'error') {
    return { bg: 'var(--status-red-soft)', color: 'var(--status-red)', label: t.mobileStatusError };
  }
  return { bg: 'var(--status-green-soft)', color: 'var(--status-green)', label: t.mobileStatusRunning };
}

/** 优先按后端结构化隧道错误码映射当前语言文案，避免英文界面出现中文错误 */
function resolveTunnelErrorText(
  tunnel: { error?: string | null; errorCode?: string | null } | undefined,
  t: ReturnType<typeof getDict>,
): string {
  switch (tunnel?.errorCode) {
    case 'tunnel_binary_missing':
      return t.mobileTunnelErrBinaryMissing;
    case 'tunnel_spawn_failed':
      return t.mobileTunnelErrSpawnFailed;
    case 'tunnel_exited':
      return t.mobileTunnelErrExited;
    case 'tunnel_timeout':
      return t.mobileTunnelErrTimeout;
    default:
      return tunnel?.error || t.mobileTunnelErrGeneric;
  }
}

export function MobileAccessModal() {
  const {
    lang,
    configAutoStopMinutes,
    mobileModalOpen,
    mobileStatus,
    setMobileModalOpen,
    startMobileServer,
    stopMobileServer,
    retryMobileTunnel,
    updateMobileAutoStop,
    refreshMobilePairing,
    revokeMobileSession,
    pushToast,
  } = useWorkbenchStore(
    useShallow((s) => ({
      lang: s.config.lang,
      configAutoStopMinutes: s.config.mobileAutoStopMinutes,
      mobileModalOpen: s.mobileModalOpen,
      mobileStatus: s.mobileStatus,
      setMobileModalOpen: s.setMobileModalOpen,
      startMobileServer: s.startMobileServer,
      stopMobileServer: s.stopMobileServer,
      retryMobileTunnel: s.retryMobileTunnel,
      updateMobileAutoStop: s.updateMobileAutoStop,
      refreshMobilePairing: s.refreshMobilePairing,
      revokeMobileSession: s.revokeMobileSession,
      pushToast: s.pushToast,
    })),
  );

  const t = getDict(lang);
  const desktop = isTauriRuntime();

  const [busy, setBusy] = useState(false);
  const [retryingTunnel, setRetryingTunnel] = useState(false);
  const [refreshingQr, setRefreshingQr] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [qrSvg, setQrSvg] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const [expiredAt, setExpiredAt] = useState<number | null>(null);

  const running = !!mobileStatus?.running;
  const autoStopMinutes = mobileStatus?.autoStopMinutes ?? configAutoStopMinutes ?? 120;
  const sessions = mobileStatus?.sessions || [];
  const tunnel = mobileStatus?.tunnel;

  const pairExpiresAt = mobileStatus?.pairExpiresAt ?? null;
  const pairExpired =
    !!pairExpiresAt && (Date.now() >= pairExpiresAt || expiredAt === pairExpiresAt);
  const pairConsumed = !!mobileStatus?.pairConsumed;
  const activePairUrl =
    running && !pairExpired && !pairConsumed ? mobileStatus?.pairUrl || null : null;

  useEffect(() => {
    let cancelled = false;
    if (!activePairUrl) {
      setQrSvg('');
      return;
    }
    void QRCode.toString(activePairUrl, {
      type: 'svg',
      margin: 2,
      width: 180,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#111827',
        light: '#ffffff',
      },
    })
      .then((svg) => {
        if (!cancelled) setQrSvg(svg);
      })
      .catch(() => {
        if (!cancelled) setQrSvg('');
      });
    return () => {
      cancelled = true;
    };
  }, [activePairUrl]);

  useDialogA11y(mobileModalOpen, () => setMobileModalOpen(false));

  if (!mobileModalOpen) return null;

  const handleStart = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await startMobileServer(autoStopMinutes);
      pushToast(t.mobileStartedToast, 'ok');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await stopMobileServer();
      pushToast(t.mobileStoppedToast, 'info');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRetryTunnel = async () => {
    if (retryingTunnel) return;
    setRetryingTunnel(true);
    setErrorMsg(null);
    try {
      await retryMobileTunnel();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setRetryingTunnel(false);
    }
  };

  /** 防连点刷新一次性配对二维码 */
  const handleRefreshPairing = async () => {
    if (refreshingQr) return;
    setRefreshingQr(true);
    setErrorMsg(null);
    try {
      await refreshMobilePairing();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshingQr(false);
    }
  };

  const handleAutoStopChange = async (mins: number) => {
    setErrorMsg(null);
    try {
      await updateMobileAutoStop(mins);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCopyUrl = async () => {
    const target = activePairUrl || mobileStatus?.baseUrl;
    if (!target) return;
    try {
      await navigator.clipboard.writeText(target);
      setCopied(true);
      pushToast(t.mobileCopiedUrl, 'ok');
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const statusTone = resolveMobileStatusTone(running, tunnel?.state, t);

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'var(--backdrop-mask)' }}
      onClick={() => setMobileModalOpen(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-w-[560px] max-h-[88vh] rounded-[18px] flex flex-col overflow-hidden ap-lg ap-lg-thick"
        style={{ boxShadow: 'var(--shadow-modal)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="px-6 py-4 flex items-center gap-3.5 shrink-0"
          style={{ borderBottom: '1px solid var(--hairline-soft)' }}
        >
          <div
            className="w-10 h-10 rounded-[11px] flex items-center justify-center shrink-0"
            style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
          >
            <Smartphone className="w-[19px] h-[19px]" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h2 className="text-[16px] font-semibold" style={{ color: 'var(--text-1)' }}>
                {t.mobileModalTitle}
              </h2>
              <span
                className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full whitespace-nowrap"
                style={{ background: statusTone.bg, color: statusTone.color }}
              >
                {statusTone.label}
              </span>
            </div>
            <p className="mt-0.5 text-[12.5px] leading-snug" style={{ color: 'var(--text-3)' }}>
              {t.mobileModalSub}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setMobileModalOpen(false)}
            className="w-8 h-8 rounded-[9px] inline-flex items-center justify-center ap-ease hover:bg-[var(--bg-subtle-hover)] shrink-0"
            style={{ color: 'var(--text-3)' }}
            aria-label={t.close}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {!desktop && (
            <div
              className="px-3.5 py-2.5 rounded-[10px] text-[12.5px]"
              style={{
                background: 'var(--status-orange-soft)',
                color: 'var(--status-orange)',
              }}
            >
              {t.mobileDesktopOnly}
            </div>
          )}

          {errorMsg && (
            <div
              className="px-3.5 py-2.5 rounded-[10px] flex items-start gap-2 text-[12.5px]"
              style={{
                background: 'var(--status-red-soft)',
                color: 'var(--status-red)',
              }}
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span className="flex-1 break-words">{errorMsg}</span>
            </div>
          )}

          {/* Main Card: Off State vs Running QR State */}
          {!running ? (
            <div
              className="p-6 rounded-[12px] flex flex-col items-center text-center gap-3.5"
              style={{
                background: 'var(--bg-sidebar)',
                border: '1px solid var(--hairline-soft)',
              }}
            >
              <p className="text-[12.5px] leading-relaxed max-w-[340px]" style={{ color: 'var(--text-2)' }}>
                {t.mobileOffDesc}
              </p>
              <button
                type="button"
                disabled={!desktop || busy}
                onClick={() => void handleStart()}
                className="ap-btn-primary px-5 py-2.5 rounded-[11px] text-[13.5px] font-semibold inline-flex items-center gap-2"
              >
                {busy ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Power className="w-4 h-4" />
                )}
                {t.mobileStartBtn}
              </button>
            </div>
          ) : (
            <div
              className="p-5 rounded-[14px] space-y-3"
              style={{
                background: 'var(--bg-sidebar)',
                border: '1px solid var(--hairline-soft)',
              }}
            >
              {tunnel?.state === 'starting' ? (
                <div className="py-10 flex flex-col items-center justify-center text-center gap-3">
                  <Loader2
                    className="w-7 h-7 animate-spin"
                    style={{ color: 'var(--accent)' }}
                  />
                  <p className="text-[13px] max-w-[340px]" style={{ color: 'var(--text-2)' }}>
                    {t.mobileTunnelStartingTip}
                  </p>
                </div>
              ) : tunnel?.state === 'error' ? (
                <div className="py-6 flex flex-col items-center text-center gap-3.5">
                  <AlertTriangle className="w-6 h-6" style={{ color: 'var(--status-orange)' }} />
                  <p className="text-[13px] leading-relaxed max-w-[360px]" style={{ color: 'var(--text-2)' }}>
                    {resolveTunnelErrorText(tunnel, t)}
                  </p>
                  <button
                    type="button"
                    disabled={retryingTunnel}
                    onClick={() => void handleRetryTunnel()}
                    className="ap-btn-primary px-4 py-2 rounded-[10px] text-[13px] font-medium inline-flex items-center gap-1.5 disabled:opacity-55"
                  >
                    {retryingTunnel && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    {t.mobileTunnelRetryBtn}
                  </button>
                </div>
              ) : activePairUrl && qrSvg ? (
                <div className="flex flex-col sm:flex-row items-center gap-6">
                  <div
                    className="p-3 rounded-[14px] bg-white shrink-0"
                    style={{
                      boxShadow: '0 4px 16px rgba(0, 0, 0, 0.08)',
                      border: '1px solid rgba(15, 23, 42, 0.08)',
                    }}
                    dangerouslySetInnerHTML={{ __html: qrSvg }}
                  />
                  <div className="flex-1 min-w-0 space-y-3 text-center sm:text-left">
                    <PairingCountdownBadge
                      pairExpiresAt={pairExpiresAt}
                      lang={lang}
                      onExpired={() => setExpiredAt(pairExpiresAt)}
                    />
                    <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--text-2)' }}>
                      {t.mobileQrHint}
                    </p>
                    {mobileStatus?.baseUrl && (
                      <div
                        className="px-3 py-2 rounded-[9px] text-[11.5px] font-mono truncate"
                        style={{
                          background: 'var(--bg-card)',
                          border: '1px solid var(--hairline-soft)',
                          color: 'var(--text-3)',
                        }}
                        title={mobileStatus.baseUrl}
                      >
                        {mobileStatus.baseUrl}
                      </div>
                    )}
                    <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2.5 pt-1">
                      <button
                        type="button"
                        onClick={() => void handleCopyUrl()}
                        className="px-3 py-1.5 rounded-[9px] text-[12.5px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap ap-ease hover:opacity-85"
                        style={{
                          background: 'var(--bg-card)',
                          border: '1px solid var(--hairline)',
                          color: 'var(--text-1)',
                        }}
                      >
                        {copied ? (
                          <Check className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--status-green)' }} />
                        ) : (
                          <Copy className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-2)' }} />
                        )}
                        {t.mobileCopyUrlBtn}
                      </button>
                      <button
                        type="button"
                        disabled={refreshingQr}
                        onClick={() => void handleRefreshPairing()}
                        className="px-3 py-1.5 rounded-[9px] text-[12.5px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap ap-ease hover:opacity-85 disabled:opacity-55"
                        style={{
                          background: 'var(--bg-card)',
                          border: '1px solid var(--hairline)',
                          color: 'var(--text-1)',
                        }}
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 shrink-0 ${refreshingQr ? 'animate-spin' : ''}`}
                          style={{ color: 'var(--text-2)' }}
                        />
                        {t.mobileRefreshQrBtn}
                      </button>
                    </div>
                    <div className="pt-0.5">
                      <button
                        type="button"
                        disabled={retryingTunnel}
                        onClick={() => void handleRetryTunnel()}
                        className="text-[11.5px] hover:underline disabled:opacity-55"
                        style={{ color: 'var(--text-3)' }}
                      >
                        {t.mobileTunnelSwitchLink}
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="py-6 flex flex-col items-center text-center gap-2.5">
                  <ShieldCheck className="w-6 h-6" style={{ color: 'var(--accent)' }} />
                  <div className="text-[13.5px] font-semibold" style={{ color: 'var(--text-1)' }}>
                    {pairConsumed ? t.mobileQrConsumedTitle : t.mobileQrExpiredTitle}
                  </div>
                  <p className="text-[12.5px] leading-relaxed max-w-[360px]" style={{ color: 'var(--text-3)' }}>
                    {pairConsumed ? t.mobileQrConsumedDesc : t.mobileQrExpiredDesc}
                  </p>
                  <button
                    type="button"
                    disabled={refreshingQr}
                    onClick={() => void handleRefreshPairing()}
                    className="ap-btn-primary px-4 py-2 rounded-[10px] text-[12.5px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap mt-1.5 disabled:opacity-55"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${refreshingQr ? 'animate-spin' : ''}`} />
                    {t.mobileRefreshQrBtn}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Connected Devices */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-semibold" style={{ color: 'var(--text-2)' }}>
                {t.mobileDevicesTitle(sessions.length)}
              </span>
              {sessions.length > 0 && (
                <button
                  type="button"
                  onClick={() => void revokeMobileSession(undefined, true)}
                  className="text-[11.5px] font-medium hover:underline"
                  style={{ color: 'var(--status-red)' }}
                >
                  {t.mobileKickAllBtn}
                </button>
              )}
            </div>
            {sessions.length === 0 ? (
              <div
                className="px-3.5 py-3 rounded-[10px] text-[12px]"
                style={{
                  background: 'var(--bg-sidebar)',
                  color: 'var(--text-3)',
                  border: '1px dashed var(--hairline)',
                }}
              >
                {t.mobileDevicesEmpty}
              </div>
            ) : (
              <div className="space-y-1.5">
                {sessions.map((s) => (
                  <div
                    key={s.id}
                    className="px-3 py-2 rounded-[10px] flex items-center gap-2.5"
                    style={{
                      background: 'var(--bg-sidebar)',
                      border: '1px solid var(--hairline-soft)',
                    }}
                  >
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ background: 'var(--status-green)' }}
                    />
                    <div className="min-w-0 flex-1">
                      <div
                        className="text-[12.5px] font-medium truncate"
                        style={{ color: 'var(--text-1)' }}
                      >
                        {s.deviceName}
                      </div>
                      <div className="text-[11px] ap-din" style={{ color: 'var(--text-3)' }}>
                        {s.clientIp} · {formatRelativeTime(s.lastSeenAt, lang)}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void revokeMobileSession(s.id, false)}
                      className="px-2.5 py-1 rounded-[7px] text-[11.5px] font-medium ap-ease hover:opacity-85"
                      style={{
                        background: 'var(--status-red-soft)',
                        color: 'var(--status-red)',
                      }}
                    >
                      {t.mobileKickBtn}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Footer: Auto-Stop & Stop Service Button */}
          <div
            className="pt-4 flex items-center justify-between gap-3"
            style={{ borderTop: '1px solid var(--hairline-soft)' }}
          >
            <div className="flex items-center gap-2.5">
              <span className="text-[12.5px] font-medium whitespace-nowrap" style={{ color: 'var(--text-2)' }}>
                {t.mobileAutoStopLabel}
              </span>
              <GlassSelect
                value={String(autoStopMinutes)}
                disabled={!desktop}
                onChange={(nextVal) => void handleAutoStopChange(Number(nextVal))}
                ariaLabel={t.mobileAutoStopLabel}
                size="sm"
                menuMinWidth={160}
                options={[
                  { value: '30', label: t.mobileAutoStop30 },
                  { value: '120', label: t.mobileAutoStop120 },
                  { value: '480', label: t.mobileAutoStop480 },
                  { value: '0', label: t.mobileAutoStopNever },
                ]}
              />
            </div>

            {running && (
              <button
                type="button"
                disabled={!desktop || busy}
                onClick={() => void handleStop()}
                className="px-4 py-2 rounded-[10px] text-[12.5px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap ap-ease shrink-0"
                style={{
                  background: 'var(--status-red-soft)',
                  color: 'var(--status-red)',
                }}
              >
                <Power className="w-3.5 h-3.5" />
                {t.mobileStopBtn}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
