import { useCallback, useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  AlertCircle,
  Check,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { ConfirmDialog } from '@/components/Dialogs';
import {
  SettingsBlock,
  SettingsGroup,
  SettingsRow,
  SettingsSwitch,
  matchesSettingsQuery,
} from '@/components/settings/SettingsPrimitives';
import { toVirtualDocPath } from '@/domain/docRoots';
import type { McpAuditEntry, McpServerStatus, ViewKey } from '@/domain/types';
import { getDict } from '@/i18n';
import {
  MCP_CLIENT_PRESETS,
  buildMcpClientSnippet,
  maskMcpToken,
  mcpApi,
  type McpClientKind,
} from '@/services/mcp';
import { isTauriRuntime } from '@/services/storage';
import { useWorkbenchStore } from '@/store/workbenchStore';

/** 将审计日志时间戳格式化为紧凑的月-日 时:分 */
function formatAuditTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 判断搜索词是否命中本地智能体接入分组 */
export function matchesMcpSettingsQuery(
  query: string,
  t: ReturnType<typeof getDict>,
): boolean {
  const presetNames = MCP_CLIENT_PRESETS.map((p) => `${p.labelZh} ${p.labelEn}`).join(' ');
  return matchesSettingsQuery(
    query,
    'MCP 127.0.0.1 39127 token stdio',
    presetNames,
    t.secAgentMcp,
    t.mcpEnableLabel,
    t.mcpEnableDesc,
    t.mcpPortLabel,
    t.mcpTokenLabel,
    t.mcpConfirmDeleteLabel,
    t.mcpConnectGuideTitle,
    t.mcpAuditTitle,
  );
}

export interface McpAgentSettingsPanelProps {
  /** 全局设置搜索关键词（非空时仅在命中时渲染该分组） */
  searchQuery?: string;
  /** 搜索态下显示的所属板块徽标文本 */
  categoryBadge?: string;
  /** 点击所属板块徽标切回对应分类 */
  onCategoryClick?: () => void;
}

/** 设置页「智能体接入（MCP）」一体化服务控制面板 */
export function McpAgentSettingsPanel({
  searchQuery = '',
  categoryBadge,
  onCategoryClick,
}: McpAgentSettingsPanelProps = {}) {
  const { lang, setView, openDoc, pushToast } = useWorkbenchStore(
    useShallow((s) => ({
      lang: s.config.lang,
      setView: s.setView,
      openDoc: s.openDoc,
      pushToast: s.pushToast,
    })),
  );
  const t = getDict(lang);
  const zh = lang === 'zh';
  const desktop = isTauriRuntime();

  const [status, setStatus] = useState<McpServerStatus | null>(null);
  const [portInput, setPortInput] = useState('39127');
  const lastSyncedPortRef = useRef<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [clientTab, setClientTab] = useState<McpClientKind>('antigravity');
  const [copiedKey, setCopiedKey] = useState<'token' | 'snippet' | null>(null);
  const [confirmRotate, setConfirmRotate] = useState(false);

  /** 拉取最新本地 MCP 状态快照并仅在后端端口实际变化时同步端口输入框 */
  const loadStatus = useCallback(async () => {
    const snap = await mcpApi.getStatus();
    setStatus(snap);
    if (lastSyncedPortRef.current !== snap.port) {
      lastSyncedPortRef.current = snap.port;
      setPortInput(String(snap.port));
    }
  }, []);

  useEffect(() => {
    void loadStatus();
    let unlisten: (() => void) | null = null;
    void mcpApi.onStatusChanged((next) => {
      setStatus(next);
      if (lastSyncedPortRef.current !== next.port) {
        lastSyncedPortRef.current = next.port;
        setPortInput(String(next.port));
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, [loadStatus]);

  /** 写入剪贴板并展示短暂复制成功态（兼容 WebView 权限受限时自动回退 execCommand） */
  const copyTextWithFeedback = async (
    text: string,
    key: 'token' | 'snippet',
    toastMsg: string,
  ) => {
    let copied = false;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        copied = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        copied = false;
      }
    }
    if (!copied) {
      pushToast(zh ? '复制失败，请手动选中复制' : 'Copy failed, please copy manually');
      return;
    }
    setCopiedKey(key);
    pushToast(toastMsg);
    setTimeout(() => {
      setCopiedKey((cur) => (cur === key ? null : cur));
    }, 1800);
  };

  /** 提交启停开关、端口变更或删除二次确认策略，返回是否成功 */
  const applySettings = async (next: {
    enabled: boolean;
    port: number;
    confirmDelete: boolean;
  }): Promise<boolean> => {
    if (!desktop) {
      pushToast(t.mcpDesktopOnlyHint);
      return false;
    }
    setBusy(true);
    try {
      const updated = await mcpApi.updateSettings(next);
      setStatus(updated);
      lastSyncedPortRef.current = updated.port;
      setPortInput(String(updated.port));
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pushToast(msg);
      await loadStatus();
      return false;
    } finally {
      setBusy(false);
    }
  };

  /** 校验并应用用户修改的本机回环监听端口 */
  const handleApplyPort = async () => {
    if (!status) return;
    const parsed = Number.parseInt(portInput.trim(), 10);
    if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
      pushToast(t.mcpPortInvalid);
      setPortInput(String(status.port));
      return;
    }
    const ok = await applySettings({
      enabled: status.enabled,
      port: parsed,
      confirmDelete: status.confirmDelete,
    });
    if (ok) {
      pushToast(t.mcpPortUpdated);
    }
  };

  /** 轮换私有鉴权令牌 */
  const handleRotateToken = async () => {
    setConfirmRotate(false);
    if (!desktop) return;
    setBusy(true);
    try {
      const updated = await mcpApi.rotateToken();
      setStatus(updated);
      pushToast(t.mcpTokenRotated);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  /** 清空近期智能体操作流水 */
  const handleClearLogs = async () => {
    if (!desktop) return;
    const updated = await mcpApi.clearAuditLogs();
    setStatus(updated);
    pushToast(t.mcpLogsCleared);
  };

  /** 点击审计日志条目快速定位到对应知识库文档或业务视图 */
  const handleJumpAuditEntry = (entry: McpAuditEntry) => {
    if (
      entry.targetView === 'knowledge' &&
      entry.targetPath &&
      entry.action !== 'create_folder'
    ) {
      const rootForVirtual =
        entry.targetRootId && entry.targetRootId !== 'workspace'
          ? entry.targetRootId
          : null;
      openDoc(toVirtualDocPath(rootForVirtual, entry.targetPath));
      return;
    }
    if (
      entry.targetView === 'tasks' ||
      entry.targetView === 'projects' ||
      entry.targetView === 'notes' ||
      entry.targetView === 'stickies' ||
      entry.targetView === 'knowledge'
    ) {
      setView(entry.targetView as ViewKey);
    }
  };

  if (searchQuery.trim() && !matchesMcpSettingsQuery(searchQuery, t)) {
    return null;
  }

  const currentStatus: McpServerStatus = status ?? {
    enabled: false,
    running: false,
    port: 39127,
    endpointUrl: 'http://127.0.0.1:39127/mcp',
    sseUrl: 'http://127.0.0.1:39127/mcp/sse',
    token: '',
    confirmDelete: true,
    lastError: null,
    recentLogs: [],
  };

  const portChanged = portInput.trim() !== String(currentStatus.port);
  const displaySnippet = buildMcpClientSnippet(clientTab, currentStatus, !showToken);
  const rawSnippet = buildMcpClientSnippet(clientTab, currentStatus, false);
  const activePreset =
    MCP_CLIENT_PRESETS.find((item) => item.id === clientTab) ?? MCP_CLIENT_PRESETS[0];

  let statusBadgeBg = 'var(--bg-subtle)';
  let statusBadgeColor = 'var(--text-3)';
  let statusDotColor = 'var(--text-3)';
  let statusBadgeText: string = t.mcpStatusStopped;
  if (currentStatus.running) {
    statusBadgeBg = 'var(--status-green-soft)';
    statusBadgeColor = 'var(--status-green)';
    statusDotColor = 'var(--status-green)';
    statusBadgeText = `${t.mcpStatusRunning} · 127.0.0.1:${currentStatus.port}`;
  } else if (currentStatus.lastError) {
    statusBadgeBg = 'var(--status-red-soft)';
    statusBadgeColor = 'var(--status-red)';
    statusDotColor = 'var(--status-red)';
    statusBadgeText = t.mcpStatusError;
  }

  let toggleTokenTitle = 'Show token';
  if (showToken && zh) {
    toggleTokenTitle = '隐藏令牌';
  } else if (showToken && !zh) {
    toggleTokenTitle = 'Hide token';
  } else if (!showToken && zh) {
    toggleTokenTitle = '显示令牌';
  }

  let deleteConfirmDesc: string = t.mcpConfirmDeleteOffDesc;
  if (currentStatus.confirmDelete) {
    deleteConfirmDesc = t.mcpConfirmDeleteOnDesc;
  }

  return (
    <>
      <SettingsGroup
        title={t.secAgentMcp}
        categoryBadge={categoryBadge}
        onCategoryClick={onCategoryClick}
        hint="127.0.0.1"
      >
        {/* 1. 服务总开关与实时状态胶囊 */}
        <SettingsRow
          label={
            <>
              <span>{t.mcpEnableLabel}</span>
              <span
                className="inline-flex items-center gap-1.5 text-[11.5px] font-medium px-2.5 py-0.5 rounded-full ap-din"
                style={{
                  background: statusBadgeBg,
                  color: statusBadgeColor,
                }}
              >
                <span
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{ background: statusDotColor }}
                />
                {statusBadgeText}
              </span>
            </>
          }
          description={t.mcpEnableDesc}
        >
          <SettingsSwitch
            checked={currentStatus.enabled}
            disabled={busy || !desktop}
            ariaLabel={t.mcpEnableLabel}
            onToggle={() => {
              void applySettings({
                enabled: !currentStatus.enabled,
                port: currentStatus.port,
                confirmDelete: currentStatus.confirmDelete,
              });
            }}
          />
        </SettingsRow>

        {currentStatus.lastError && (
          <SettingsBlock
            className="py-2.5"
            style={{ background: 'var(--status-red-soft)' }}
          >
            <div
              className="flex items-start gap-2 text-[12px]"
              style={{ color: 'var(--status-red)' }}
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{currentStatus.lastError}</span>
            </div>
          </SettingsBlock>
        )}

        {/* 2. 本机回环监听端口 */}
        <SettingsRow label={t.mcpPortLabel} compact>
          <span className="text-[12px] ap-din" style={{ color: 'var(--text-3)' }}>
            127.0.0.1:
          </span>
          <input
            type="number"
            min={1024}
            max={65535}
            value={portInput}
            disabled={busy || !desktop}
            onChange={(e) => setPortInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && portChanged) {
                void handleApplyPort();
              }
            }}
            className="ap-input ap-din h-[30px] px-2.5 py-0 text-[12.5px] w-[96px]"
          />
          {portChanged && (
            <button
              type="button"
              disabled={busy || !desktop}
              onClick={() => void handleApplyPort()}
              className="ap-btn ap-btn-primary ap-btn-sm"
            >
              {t.mcpApplyPortBtn}
            </button>
          )}
        </SettingsRow>

        {/* 3. 本机私有访问令牌 */}
        <SettingsRow label={t.mcpTokenLabel} compact>
          <code
            className="max-w-[230px] sm:max-w-[280px] truncate h-[30px] px-2.5 rounded-[8px] inline-flex items-center text-[11.5px] font-mono select-all"
            style={{
              background: 'var(--bg-subtle)',
              border: '0.5px solid var(--hairline-soft)',
              color: 'var(--text-2)',
            }}
          >
            {showToken ? currentStatus.token : maskMcpToken(currentStatus.token)}
          </code>
          <button
            type="button"
            onClick={() => setShowToken((v) => !v)}
            className="ap-btn h-[30px] w-[30px] p-0 flex items-center justify-center shrink-0"
            title={toggleTokenTitle}
            aria-label={toggleTokenTitle}
          >
            {showToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            disabled={!currentStatus.token}
            onClick={() =>
              void copyTextWithFeedback(currentStatus.token, 'token', t.mcpTokenCopied)
            }
            className="ap-btn ap-btn-sm"
          >
            {copiedKey === 'token' ? (
              <Check className="w-3.5 h-3.5" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
            {copiedKey === 'token' ? t.copied : t.copy}
          </button>
          <button
            type="button"
            disabled={busy || !desktop}
            onClick={() => setConfirmRotate(true)}
            className="ap-btn ap-btn-sm"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            {t.mcpRotateTokenBtn}
          </button>
        </SettingsRow>

        {/* 4. 删除操作两阶段二次确认护栏 */}
        <SettingsRow
          label={t.mcpConfirmDeleteLabel}
          description={
            <div className="space-y-1">
              <div>{deleteConfirmDesc}</div>
              <div className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
                {t.mcpScopeHint}
              </div>
            </div>
          }
        >
          <SettingsSwitch
            checked={currentStatus.confirmDelete}
            disabled={busy || !desktop}
            ariaLabel={t.mcpConfirmDeleteLabel}
            onToggle={() => {
              void applySettings({
                enabled: currentStatus.enabled,
                port: currentStatus.port,
                confirmDelete: !currentStatus.confirmDelete,
              });
            }}
          />
        </SettingsRow>

        {/* 5. 一键接入外部智能体配置代码舱 */}
        <SettingsBlock className="space-y-3">
          <div>
            <div className="text-[13.5px] font-medium" style={{ color: 'var(--text-1)' }}>
              {t.mcpConnectGuideTitle}
            </div>
            <div className="text-[12px] mt-0.5 leading-relaxed" style={{ color: 'var(--text-3)' }}>
              {t.mcpConnectGuideDesc}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {MCP_CLIENT_PRESETS.map((preset) => {
              const active = preset.id === clientTab;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => setClientTab(preset.id)}
                  className="h-[26px] px-2.5 rounded-full text-[11.5px] font-medium ap-ease"
                  style={{
                    background: active ? 'var(--sel)' : 'var(--bg-subtle)',
                    color: active ? 'var(--text-1)' : 'var(--text-2)',
                    border: active
                      ? '1px solid var(--accent)'
                      : '0.5px solid var(--hairline)',
                  }}
                >
                  {zh ? preset.labelZh : preset.labelEn}
                </button>
              );
            })}
          </div>

          <div
            className="rounded-[10px] overflow-hidden"
            style={{
              background: 'var(--code-card-bg)',
              border: '0.5px solid var(--hairline)',
            }}
          >
            <div
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
              style={{ borderBottom: '0.5px solid var(--hairline-soft)' }}
            >
              <span className="text-[11.5px] leading-snug" style={{ color: 'var(--text-3)' }}>
                {zh ? activePreset.hintZh : activePreset.hintEn}
              </span>
              <button
                type="button"
                onClick={() =>
                  void copyTextWithFeedback(rawSnippet, 'snippet', t.mcpSnippetCopied)
                }
                className="ap-btn ap-btn-primary h-[26px] px-2.5 py-0 text-[11.5px] shrink-0"
              >
                {copiedKey === 'snippet' ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                {copiedKey === 'snippet' ? t.copied : t.mcpCopyConfigBtn}
              </button>
            </div>
            <pre
              className="p-3 text-[11.5px] font-mono leading-relaxed overflow-x-auto select-text"
              style={{ color: 'var(--code-fg)' }}
            >
              {displaySnippet}
            </pre>
          </div>
        </SettingsBlock>

        {/* 6. 近期智能体操作审计流水 */}
        <SettingsBlock className="p-0">
          <div className="flex items-center justify-between gap-2 px-4 py-2.5">
            <div>
              <div className="text-[13px] font-medium" style={{ color: 'var(--text-1)' }}>
                {t.mcpAuditTitle}
              </div>
              <div className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
                {t.mcpAuditDesc}
              </div>
            </div>
            {currentStatus.recentLogs.length > 0 && (
              <button
                type="button"
                onClick={() => void handleClearLogs()}
                className="ap-btn ap-btn-sm text-[11.5px]"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {t.mcpClearLogsBtn}
              </button>
            )}
          </div>

          {currentStatus.recentLogs.length === 0 ? (
            <div
              className="px-4 py-4 text-center text-[12px]"
              style={{
                borderTop: '0.5px solid var(--hairline-soft)',
                color: 'var(--text-3)',
              }}
            >
              {t.mcpAuditEmpty}
            </div>
          ) : (
            <div className="max-h-[240px] overflow-y-auto">
              {currentStatus.recentLogs.slice(0, 20).map((entry) => {
                const clickable = Boolean(entry.targetView);
                return (
                  <div
                    key={entry.id}
                    className="flex items-center justify-between gap-3 px-4 py-2 text-[12px]"
                    style={{ borderTop: '0.5px solid var(--hairline-soft)' }}
                  >
                    <div className="min-w-0 flex-1 flex items-center gap-2">
                      <span
                        className="ap-din text-[11px] shrink-0"
                        style={{ color: 'var(--text-3)' }}
                      >
                        {formatAuditTime(entry.timestamp)}
                      </span>
                      <span
                        className="px-1.5 py-0.5 rounded-[4px] text-[10.5px] font-medium shrink-0"
                        style={{
                          background: 'var(--bg-subtle)',
                          color: 'var(--text-2)',
                        }}
                      >
                        {entry.clientName}
                      </span>
                      <span className="truncate" style={{ color: 'var(--text-1)' }}>
                        {entry.summary}
                      </span>
                    </div>
                    {clickable && (
                      <button
                        type="button"
                        onClick={() => handleJumpAuditEntry(entry)}
                        className="inline-flex items-center gap-1 text-[11.5px] shrink-0 hover:underline"
                        style={{ color: 'var(--accent)' }}
                      >
                        <span>{t.mcpJumpToTarget}</span>
                        <ExternalLink className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </SettingsBlock>
      </SettingsGroup>

      <ConfirmDialog
        open={confirmRotate}
        title={t.mcpRotateTokenBtn}
        body={t.mcpRotateConfirmBody}
        confirmLabel={t.confirm}
        cancelLabel={t.cancel}
        danger
        onConfirm={() => void handleRotateToken()}
        onCancel={() => setConfirmRotate(false)}
      />
    </>
  );
}
