import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { McpServerStatus } from '@/domain/types';
import { isTauriRuntime } from '@/services/storage';

/** 接入向导支持的主流与前沿智能体客户端配置类型 */
export type McpClientKind =
  | 'antigravity'
  | 'codex'
  | 'claude'
  | 'glm'
  | 'deepseek'
  | 'cursor'
  | 'opencode'
  | 'stdio';

/** 单个智能体客户端预设的展示名称与贴士描述 */
export interface McpClientPresetMeta {
  id: McpClientKind;
  labelZh: string;
  labelEn: string;
  hintZh: string;
  hintEn: string;
}

/** 前沿智能体客户端一键接入预设清单 */
export const MCP_CLIENT_PRESETS: readonly McpClientPresetMeta[] = [
  {
    id: 'antigravity',
    labelZh: 'Antigravity',
    labelEn: 'Antigravity',
    hintZh: '粘贴至 ~/.gemini/antigravity/mcp_config.json（使用原生 serverUrl，同时兼容 Windsurf）',
    hintEn: 'Paste into ~/.gemini/antigravity/mcp_config.json (uses serverUrl; also works in Windsurf)',
  },
  {
    id: 'codex',
    labelZh: 'Codex',
    labelEn: 'Codex',
    hintZh: '追加至 ~/.codex/config.toml 后新开 Codex 会话即可生效',
    hintEn: 'Append to ~/.codex/config.toml and start a new Codex session',
  },
  {
    id: 'claude',
    labelZh: 'Claude Code',
    labelEn: 'Claude Code',
    hintZh: '在终端执行下方命令即可全局注册（所有项目通用）',
    hintEn: 'Run in terminal to register globally across all projects',
  },
  {
    id: 'glm',
    labelZh: 'GLM / 智谱',
    labelEn: 'GLM / Zhipu',
    hintZh: '适用于智谱 GLM 编程套件、Cline / Roo Code 等标准 HTTP 协议配置',
    hintEn: 'For Zhipu GLM coding tools, Cline, Roo Code, and standard HTTP MCP configs',
  },
  {
    id: 'deepseek',
    labelZh: 'DeepSeek / Cherry',
    labelEn: 'DeepSeek / Cherry',
    hintZh: '在 Cherry Studio、Chatbox、Trae 等常用 DeepSeek 客户端中选择「从 JSON 导入」粘贴',
    hintEn: 'Import via JSON in Cherry Studio, Chatbox, Trae, and other DeepSeek hosts',
  },
  {
    id: 'cursor',
    labelZh: 'Cursor / 通用',
    labelEn: 'Cursor / Generic',
    hintZh: '粘贴至 ~/.cursor/mcp.json 或其他支持标准 url + headers 的客户端',
    hintEn: 'Paste into ~/.cursor/mcp.json or any standard url + headers MCP client',
  },
  {
    id: 'opencode',
    labelZh: 'OpenCode',
    labelEn: 'OpenCode',
    hintZh: '写入 opencode.json（常用于搭配 GLM、DeepSeek、Kimi 等模型）',
    hintEn: 'Add to opencode.json (popular with GLM, DeepSeek, Kimi, etc.)',
  },
  {
    id: 'stdio',
    labelZh: 'stdio 桥接',
    labelEn: 'stdio Bridge',
    hintZh: '适用于仅支持命令行启动的旧版客户端（需本机 Node.js，且仅在锚点桌面端运行时可用）',
    hintEn: 'For stdio-only legacy clients (requires Node.js; works only while Anchor desktop is running)',
  },
];

/** 默认浏览器预览态返回的离线状态快照 */
const BROWSER_FALLBACK_MCP_STATUS: McpServerStatus = {
  enabled: false,
  running: false,
  port: 39127,
  endpointUrl: 'http://127.0.0.1:39127/mcp',
  sseUrl: 'http://127.0.0.1:39127/mcp/sse',
  token: 'anchor-local-preview-token',
  confirmDelete: true,
  lastError: null,
  recentLogs: [],
};

/** 对令牌执行中段掩码，避免屏幕共享或旁人窥视完整访问密钥 */
export function maskMcpToken(token: string): string {
  const trimmed = token.trim();
  if (trimmed.length <= 12) {
    return '••••••••••••';
  }
  return `${trimmed.slice(0, 6)}••••••••••••${trimmed.slice(-4)}`;
}

/** 按所选客户端类型生成带端口与鉴权头的即用接入配置代码 */
export function buildMcpClientSnippet(
  client: McpClientKind,
  status: Pick<McpServerStatus, 'endpointUrl' | 'token'>,
  maskToken: boolean,
): string {
  const effectiveToken = maskToken ? maskMcpToken(status.token) : status.token;
  if (client === 'antigravity') {
    return JSON.stringify(
      {
        mcpServers: {
          anchor: {
            serverUrl: status.endpointUrl,
            headers: {
              Authorization: `Bearer ${effectiveToken}`,
            },
          },
        },
      },
      null,
      2,
    );
  }
  if (client === 'codex') {
    return [
      '[mcp_servers.anchor]',
      `url = "${status.endpointUrl}"`,
      `http_headers = { Authorization = "Bearer ${effectiveToken}" }`,
    ].join('\n');
  }
  if (client === 'claude') {
    return `claude mcp add -s user --transport http anchor ${status.endpointUrl} --header "Authorization: Bearer ${effectiveToken}"`;
  }
  if (client === 'glm') {
    return JSON.stringify(
      {
        mcpServers: {
          anchor: {
            type: 'http',
            url: status.endpointUrl,
            headers: {
              Authorization: `Bearer ${effectiveToken}`,
            },
          },
        },
      },
      null,
      2,
    );
  }
  if (client === 'deepseek') {
    return JSON.stringify(
      {
        mcpServers: {
          anchor: {
            type: 'streamableHttp',
            url: status.endpointUrl,
            headers: {
              Authorization: `Bearer ${effectiveToken}`,
            },
          },
        },
      },
      null,
      2,
    );
  }
  if (client === 'opencode') {
    return JSON.stringify(
      {
        mcp: {
          servers: {
            anchor: {
              type: 'remote',
              url: status.endpointUrl,
              enabled: true,
              headers: {
                Authorization: `Bearer ${effectiveToken}`,
              },
            },
          },
        },
      },
      null,
      2,
    );
  }
  if (client === 'stdio') {
    return JSON.stringify(
      {
        mcpServers: {
          anchor: {
            command: 'npx',
            args: [
              '-y',
              'mcp-remote',
              status.endpointUrl,
              '--header',
              `Authorization: Bearer ${effectiveToken}`,
            ],
          },
        },
      },
      null,
      2,
    );
  }
  return JSON.stringify(
    {
      mcpServers: {
        anchor: {
          url: status.endpointUrl,
          headers: {
            Authorization: `Bearer ${effectiveToken}`,
          },
        },
      },
    },
    null,
    2,
  );
}

/** 本地智能体协议（MCP）设置页 IPC 调用封装 */
export const mcpApi = {
  /** 获取本地 MCP 服务运行态、监听地址、私有令牌与近期操作流水 */
  async getStatus(): Promise<McpServerStatus> {
    if (!isTauriRuntime()) {
      return BROWSER_FALLBACK_MCP_STATUS;
    }
    return invoke<McpServerStatus>('get_mcp_server_status_cmd');
  },

  /** 更新启用开关、监听端口与删除二次确认开关，并热启停本地回环监听 */
  async updateSettings(params: {
    enabled: boolean;
    port: number;
    confirmDelete: boolean;
  }): Promise<McpServerStatus> {
    if (!isTauriRuntime()) {
      return {
        ...BROWSER_FALLBACK_MCP_STATUS,
        enabled: params.enabled,
        port: params.port,
        confirmDelete: params.confirmDelete,
      };
    }
    return invoke<McpServerStatus>('update_mcp_settings_cmd', {
      enabled: params.enabled,
      port: params.port,
      confirmDelete: params.confirmDelete,
    });
  },

  /** 重新轮换本机私有鉴权令牌并持久化到 config.json */
  async rotateToken(): Promise<McpServerStatus> {
    if (!isTauriRuntime()) {
      return BROWSER_FALLBACK_MCP_STATUS;
    }
    return invoke<McpServerStatus>('rotate_mcp_token_cmd');
  },

  /** 清空本机缓存中的近期智能体操作流水 */
  async clearAuditLogs(): Promise<McpServerStatus> {
    if (!isTauriRuntime()) {
      return BROWSER_FALLBACK_MCP_STATUS;
    }
    return invoke<McpServerStatus>('clear_mcp_audit_logs_cmd');
  },

  /** 监听后端推送的 MCP 状态与最新操作流水变更事件 */
  async onStatusChanged(cb: (status: McpServerStatus) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) {
      return () => {};
    }
    return listen<McpServerStatus>('mcp://status-changed', (ev) => cb(ev.payload));
  },
};
