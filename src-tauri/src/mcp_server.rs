use crate::doc_roots::{
    allowed_bitmap_mime_from_ext, doc_stem_for_assets, is_external_markdown_name, list_doc_roots,
    resolve_doc_root, save_external_doc_asset_bytes, unmount_doc_root, DocRootConfig,
    ResolvedDocRoot,
};
use crate::docs::{
    create_doc_folder_in_root, delete_doc_entry_in_root, list_docs_tree_in_root,
    migrate_doc_history_on_rename_in_root, read_doc_file_in_root,
    record_doc_history_snapshot_in_root, rename_doc_entry_in_root, resolve_doc_path_in_root,
    search_docs_in_root, write_doc_file_in_root, DocEntry,
};
use crate::screenshot::decode_base64;
use crate::sticky::{generate_sticky_id, normalize_sticky_color, upsert_sticky_in_file};
use crate::storage::{
    atomic_write_text, default_mcp_port, ensure_daily_snapshot, infer_mime_type, load_workspace,
    normalize_pasted_local_path, save_attachment_bytes, AppConfig, McpRecentDir, SelfWriteTracker,
};
use axum::extract::{DefaultBodyLimit, Query, State};
use axum::http::header::{AUTHORIZATION, CONTENT_TYPE, ORIGIN};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{Datelike, Duration as ChronoDuration, Local, NaiveDate, TimeZone};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeSet, HashMap};
use std::convert::Infallible;
use std::fs;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, oneshot, watch};

/// 协议版本号常量（优先支持 Streamable HTTP 2025-03-26，并向后兼容 2024-11-05）
const DEFAULT_PROTOCOL_VERSION: &str = "2025-03-26";
/// 工作区知识库统一根标识
pub const WORKSPACE_ROOT_ID: &str = "workspace";
/// 删除二次确认码有效期（3 分钟）
const DELETE_CONFIRM_TTL_MS: u64 = 180_000;
/// 防大模型在同一轮对话中自动核销确认码的最小人工阅读间隔（3 秒）
const DELETE_CONFIRM_MIN_WAIT_MS: u64 = 3_000;
/// 待核销删除确认码池容量上限
const MAX_PENDING_DELETE_TICKETS: usize = 64;
/// 本机近期智能体操作流水最大留存条数
const MAX_AUDIT_LOGS: usize = 50;
/// 最近常用沉淀目录最大持久化条数（展示前 3 条）
const MAX_RECENT_DIRS: usize = 10;
/// 单次协议请求体上限（24 MB，足以容纳长篇 Markdown 文档与 Base64 编码的高清图片）
const MAX_MCP_BODY_BYTES: usize = 24 * 1024 * 1024;
/// 单张文档位图图片字节上限（30 MB，与外部资产写入上限一致）
const MAX_MCP_IMAGE_BYTES: usize = 30 * 1024 * 1024;
/// 单个待办/灵感普通文件附件字节上限（50 MB，与工作区附件上限一致）
const MAX_MCP_ATTACHMENT_BYTES: usize = 50 * 1024 * 1024;
/// 单次批量附加图片/附件数量上限
const MAX_MCP_MEDIA_BATCH: usize = 20;
/// 本机审计日志文件名（存放在 `<app_cache_dir>/mcp-audit.json`，物理隔离不入 Git）
const AUDIT_LOG_FILE_NAME: &str = "mcp-audit.json";

/// 本机智能体操作审计流水条目
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpAuditEntry {
    pub id: String,
    pub timestamp: u64,
    pub client_name: String,
    pub tool: String,
    pub action: String,
    pub summary: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_view: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_root_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_path: Option<String>,
}

/// 本地 MCP 中枢写入分片后通知桌面主窗增量合并的事件载荷
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShardUpdateEvent {
    pub shard: String,
    pub items: Vec<Value>,
}

/// 返回前端设置页展示的本地 MCP 服务状态快照
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerStatus {
    pub enabled: bool,
    pub running: bool,
    pub port: u16,
    pub endpoint_url: String,
    pub sse_url: String,
    pub token: String,
    pub confirm_delete: bool,
    pub last_error: Option<String>,
    pub recent_logs: Vec<McpAuditEntry>,
}

/// 宿主桌面应用注入给 MCP 中枢的回调与共享运行态句柄
pub struct McpHostHooks {
    pub config_provider: Arc<dyn Fn() -> AppConfig + Send + Sync>,
    pub mutate_config:
        Arc<dyn Fn(Box<dyn FnOnce(&mut AppConfig) + Send>) -> Result<(), String> + Send + Sync>,
    pub tracker: SelfWriteTracker,
    pub shard_lock: Arc<Mutex<()>>,
    pub cache_dir: PathBuf,
    pub on_shard_update: Arc<dyn Fn(ShardUpdateEvent) + Send + Sync>,
    pub on_docs_update: Arc<dyn Fn(Option<String>) + Send + Sync>,
    pub on_docs_links_rewritten: Arc<dyn Fn(Vec<String>) + Send + Sync>,
    pub on_external_root_removed: Arc<dyn Fn(DocRootConfig) + Send + Sync>,
    pub on_external_watcher_sync: Arc<dyn Fn() + Send + Sync>,
    pub on_sticky_changed: Arc<dyn Fn(Value, Option<bool>) + Send + Sync>,
    pub on_status_change: Arc<dyn Fn(McpServerStatus) + Send + Sync>,
}

struct McpSession {
    client_name: String,
    last_seen_ms: u64,
}

struct PendingDeleteTicket {
    fingerprint: String,
    issued_at_ms: u64,
    expires_at_ms: u64,
}

struct McpServerInner {
    enabled: bool,
    running: bool,
    port: u16,
    token: String,
    confirm_delete: bool,
    last_error: Option<String>,
    shutdown_tx: Option<oneshot::Sender<()>>,
    sessions: HashMap<String, McpSession>,
    sse_clients: HashMap<String, mpsc::UnboundedSender<String>>,
    pending_deletes: HashMap<String, PendingDeleteTicket>,
    audit_logs: Vec<McpAuditEntry>,
}

pub struct McpHttpContext {
    inner: Mutex<McpServerInner>,
    hooks: McpHostHooks,
    sse_stop_tx: watch::Sender<bool>,
}

/// 桌面端托管的本地 MCP 协议服务状态管理器
pub struct McpServerState {
    ctx: Arc<McpHttpContext>,
}

/// 生成密码学安全随机十六进制字符串
pub fn generate_mcp_hex(num_bytes: usize) -> String {
    let mut buf = vec![0u8; num_bytes];
    if getrandom::getrandom(&mut buf).is_err() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        for (i, b) in buf.iter_mut().enumerate() {
            *b = ((nanos >> ((i % 16) * 4)) as u8) ^ ((i as u8).wrapping_mul(41));
        }
    }
    let mut out = String::with_capacity(num_bytes * 2);
    for b in buf {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

/// 归一化监听端口到合法非特权区间（1024..=65535）
pub fn normalize_mcp_port(port: u16) -> u16 {
    if port < 1024 {
        default_mcp_port()
    } else {
        port
    }
}

/// 生成当前时间戳（Unix 毫秒）
fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

/// 常量时间字节比对，防令牌时序侧信道探测
fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// 校验 Origin 请求头，拦截来自网页的跨站 DNS Rebinding / CSRF 探测
fn is_allowed_origin(origin: &str) -> bool {
    let trimmed = origin.trim().trim_end_matches('/').to_ascii_lowercase();
    if trimmed.is_empty() || trimmed == "null" {
        return true;
    }
    if trimmed == "http://127.0.0.1"
        || trimmed == "http://localhost"
        || trimmed == "https://127.0.0.1"
        || trimmed == "https://localhost"
        || trimmed == "tauri://localhost"
        || trimmed == "http://tauri.localhost"
        || trimmed == "https://tauri.localhost"
    {
        return true;
    }
    if let Some(rest) = trimmed
        .strip_prefix("http://127.0.0.1:")
        .or_else(|| trimmed.strip_prefix("http://localhost:"))
        .or_else(|| trimmed.strip_prefix("https://127.0.0.1:"))
        .or_else(|| trimmed.strip_prefix("https://localhost:"))
    {
        return !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit());
    }
    false
}

/// 读取本机缓存中的近期审计日志
fn load_audit_logs_from_disk(cache_dir: &Path) -> Vec<McpAuditEntry> {
    let path = cache_dir.join(AUDIT_LOG_FILE_NAME);
    let Ok(raw) = fs::read_to_string(&path) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<McpAuditEntry>>(&raw).unwrap_or_default()
}

/// 将审计日志原子写入本机缓存文件（绝不进入 `<dataDir>`）
fn save_audit_logs_to_disk(cache_dir: &Path, logs: &[McpAuditEntry]) {
    let path = cache_dir.join(AUDIT_LOG_FILE_NAME);
    if let Ok(serialized) = serde_json::to_string_pretty(logs) {
        let _ = atomic_write_text(&path, &(serialized + "\n"));
    }
}

/// 构造当前服务状态快照
fn snapshot_status_locked(inner: &McpServerInner) -> McpServerStatus {
    let port = normalize_mcp_port(inner.port);
    McpServerStatus {
        enabled: inner.enabled,
        running: inner.running,
        port,
        endpoint_url: format!("http://127.0.0.1:{port}/mcp"),
        sse_url: format!("http://127.0.0.1:{port}/mcp/sse"),
        token: inner.token.clone(),
        confirm_delete: inner.confirm_delete,
        last_error: inner.last_error.clone(),
        recent_logs: inner.audit_logs.clone(),
    }
}

impl McpServerState {
    /// 创建 MCP 协议服务运行态管理器（按当前配置初始化令牌与历史审计日志）
    pub fn new(initial_cfg: &AppConfig, hooks: McpHostHooks) -> Self {
        let port = normalize_mcp_port(initial_cfg.mcp_port);
        let token = if initial_cfg.mcp_token.trim().is_empty() {
            generate_mcp_hex(32)
        } else {
            initial_cfg.mcp_token.clone()
        };
        let audit_logs = load_audit_logs_from_disk(&hooks.cache_dir);
        let (sse_stop_tx, _) = watch::channel(false);
        let ctx = Arc::new(McpHttpContext {
            inner: Mutex::new(McpServerInner {
                enabled: initial_cfg.mcp_enabled,
                running: false,
                port,
                token,
                confirm_delete: initial_cfg.mcp_confirm_delete,
                last_error: None,
                shutdown_tx: None,
                sessions: HashMap::new(),
                sse_clients: HashMap::new(),
                pending_deletes: HashMap::new(),
                audit_logs,
            }),
            hooks,
            sse_stop_tx,
        });
        Self { ctx }
    }

    /// 获取当前服务状态快照
    pub fn get_status(&self) -> McpServerStatus {
        let guard = self.ctx.inner.lock().unwrap();
        snapshot_status_locked(&guard)
    }

    /// 供后端读取当前生效令牌（便于首次懒生成后写回 config.json）
    pub fn current_token(&self) -> String {
        let guard = self.ctx.inner.lock().unwrap();
        guard.token.clone()
    }

    /// 根据最新设置应用启停、端口变更与删除确认策略（强绑定桌面端在线生命周期，切端口前先验绑定防中断原服务）
    pub fn apply_settings(
        &self,
        enabled: bool,
        port: u16,
        confirm_delete: bool,
    ) -> Result<McpServerStatus, String> {
        let target_port = normalize_mcp_port(port);
        if !enabled {
            {
                let mut guard = self.ctx.inner.lock().unwrap();
                guard.enabled = false;
                guard.port = target_port;
                guard.confirm_delete = confirm_delete;
                guard.last_error = None;
            }
            return Ok(self.stop());
        }

        let (was_running, prev_port) = {
            let guard = self.ctx.inner.lock().unwrap();
            (guard.running, guard.port)
        };
        let need_bind = !was_running || prev_port != target_port;

        if need_bind {
            // 先尝试绑定目标端口，失败时保持原工作端口不断线且不写入失效端口
            let addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), target_port);
            let std_listener = match std::net::TcpListener::bind(addr) {
                Ok(l) => l,
                Err(e) => {
                    let err_msg = format!(
                        "端口 {target_port} 已被占用或无法监听，请在设置中更换其他端口 ({e})"
                    );
                    let status = {
                        let mut guard = self.ctx.inner.lock().unwrap();
                        guard.last_error = Some(err_msg.clone());
                        snapshot_status_locked(&guard)
                    };
                    (self.ctx.hooks.on_status_change)(status);
                    return Err(err_msg);
                }
            };
            if let Err(e) = std_listener.set_nonblocking(true) {
                return Err(format!("配置监听通道失败: {e}"));
            }

            if was_running {
                self.stop_listener_only();
            }
            return self.spawn_bound_listener(std_listener, target_port, confirm_delete);
        }

        let status = {
            let mut guard = self.ctx.inner.lock().unwrap();
            guard.enabled = true;
            guard.confirm_delete = confirm_delete;
            guard.last_error = None;
            snapshot_status_locked(&guard)
        };
        (self.ctx.hooks.on_status_change)(status.clone());
        Ok(status)
    }

    /// 重新轮换私有鉴权令牌并立即在运行态生效
    pub fn rotate_token(&self) -> McpServerStatus {
        let next_token = generate_mcp_hex(32);
        let status = {
            let mut guard = self.ctx.inner.lock().unwrap();
            guard.token = next_token;
            guard.sessions.clear();
            guard.pending_deletes.clear();
            snapshot_status_locked(&guard)
        };
        (self.ctx.hooks.on_status_change)(status.clone());
        status
    }

    /// 清空本机近期智能体操作流水
    pub fn clear_audit_logs(&self) -> McpServerStatus {
        let status = {
            let mut guard = self.ctx.inner.lock().unwrap();
            guard.audit_logs.clear();
            save_audit_logs_to_disk(&self.ctx.hooks.cache_dir, &guard.audit_logs);
            snapshot_status_locked(&guard)
        };
        (self.ctx.hooks.on_status_change)(status.clone());
        status
    }

    /// 停止本地回环监听并断开全部活跃 SSE 会话（供关闭开关、退出应用与重启更新调用）
    pub fn stop(&self) -> McpServerStatus {
        self.stop_listener_only();
        let status = self.get_status();
        (self.ctx.hooks.on_status_change)(status.clone());
        status
    }

    /// 内部停服：关闭监听器与 SSE 通道，不改写 `enabled` 配置标记
    fn stop_listener_only(&self) {
        let _ = self.ctx.sse_stop_tx.send(true);
        let shutdown_tx = {
            let mut guard = self.ctx.inner.lock().unwrap();
            guard.running = false;
            guard.sse_clients.clear();
            guard.shutdown_tx.take()
        };
        if let Some(tx) = shutdown_tx {
            let _ = tx.send(());
        }
    }

    /// 将已完成绑定的 127.0.0.1 监听器挂载到 axum 异步运行态
    fn spawn_bound_listener(
        &self,
        std_listener: std::net::TcpListener,
        port: u16,
        confirm_delete: bool,
    ) -> Result<McpServerStatus, String> {
        let _ = self.ctx.sse_stop_tx.send(false);
        let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();
        let router = build_mcp_router(self.ctx.clone());
        let ctx_for_task = self.ctx.clone();

        tauri::async_runtime::spawn(async move {
            let Ok(listener) = TcpListener::from_std(std_listener) else {
                let status = {
                    let mut guard = ctx_for_task.inner.lock().unwrap();
                    guard.running = false;
                    guard.last_error = Some("初始化本地监听通道失败".to_string());
                    snapshot_status_locked(&guard)
                };
                (ctx_for_task.hooks.on_status_change)(status);
                return;
            };
            let _ = axum::serve(listener, router)
                .with_graceful_shutdown(async move {
                    let _ = shutdown_rx.await;
                })
                .await;
        });

        let status = {
            let mut guard = self.ctx.inner.lock().unwrap();
            guard.enabled = true;
            guard.running = true;
            guard.port = port;
            guard.confirm_delete = confirm_delete;
            guard.last_error = None;
            guard.shutdown_tx = Some(shutdown_tx);
            snapshot_status_locked(&guard)
        };
        (self.ctx.hooks.on_status_change)(status.clone());
        Ok(status)
    }
}

/// 构造 MCP 本地回环路由器（同时支持 Streamable HTTP 与旧版 HTTP+SSE）
pub fn build_mcp_router(ctx: Arc<McpHttpContext>) -> Router {
    Router::new()
        .route("/mcp", post(handle_mcp_post).get(handle_mcp_get).delete(handle_mcp_delete))
        .route("/mcp/sse", get(handle_legacy_sse))
        .route("/mcp/message", post(handle_legacy_message))
        .route("/health", get(handle_health))
        .layer(DefaultBodyLimit::max(MAX_MCP_BODY_BYTES))
        .with_state(ctx)
}

#[derive(Deserialize, Default)]
struct AuthQuery {
    token: Option<String>,
    #[serde(rename = "sessionId")]
    session_id: Option<String>,
}

/// 校验 Origin 与私有鉴权令牌（支持 Bearer 请求头或 `?token=` 查询参数）
fn verify_mcp_auth(ctx: &McpHttpContext, headers: &HeaderMap, query: &AuthQuery) -> Result<(), Response> {
    if let Some(origin_val) = headers.get(ORIGIN).and_then(|v| v.to_str().ok()) {
        if !is_allowed_origin(origin_val) {
            return Err((
                StatusCode::FORBIDDEN,
                Json(json!({
                    "jsonrpc": "2.0",
                    "error": { "code": -32003, "message": "Forbidden Origin: Anchor MCP only accepts local requests." }
                })),
            )
                .into_response());
        }
    }

    let expected = {
        let guard = ctx.inner.lock().unwrap();
        guard.token.clone()
    };
    let bearer = headers
        .get(AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|raw| {
            let trimmed = raw.trim();
            if trimmed.len() > 7 && trimmed[..7].eq_ignore_ascii_case("bearer ") {
                Some(trimmed[7..].trim())
            } else {
                None
            }
        });
    let provided = bearer.or_else(|| query.token.as_deref().map(|t| t.trim()));

    let authorized = provided
        .filter(|t| !t.is_empty())
        .map(|t| constant_time_eq(t, &expected))
        .unwrap_or(false);

    if !authorized {
        return Err((
            StatusCode::UNAUTHORIZED,
            Json(json!({
                "jsonrpc": "2.0",
                "error": { "code": -32001, "message": "Unauthorized: invalid or missing Anchor MCP token." }
            })),
        )
            .into_response());
    }
    Ok(())
}

/// 本机存活探针（需鉴权，供桥接脚本检测锚点桌面端是否在线）
async fn handle_health(
    State(ctx): State<Arc<McpHttpContext>>,
    headers: HeaderMap,
    Query(query): Query<AuthQuery>,
) -> Response {
    if let Err(resp) = verify_mcp_auth(&ctx, &headers, &query) {
        return resp;
    }
    Json(json!({
        "ok": true,
        "server": "anchor",
        "version": env!("CARGO_PKG_VERSION"),
    }))
    .into_response()
}

/// Streamable HTTP `POST /mcp` 主入口（支持单条与批量 JSON-RPC 2.0 请求）
async fn handle_mcp_post(
    State(ctx): State<Arc<McpHttpContext>>,
    headers: HeaderMap,
    Query(query): Query<AuthQuery>,
    body: String,
) -> Response {
    if let Err(resp) = verify_mcp_auth(&ctx, &headers, &query) {
        return resp;
    }
    let parsed: Value = match serde_json::from_str(&body) {
        Ok(v) => v,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(jsonrpc_error(Value::Null, -32700, format!("JSON 解析失败: {e}"))),
            )
                .into_response();
        }
    };

    let req_session_id = headers
        .get("mcp-session-id")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let (response_payload, new_session_id) = if let Some(batch) = parsed.as_array() {
        let mut results: Vec<Value> = Vec::new();
        let mut created_sid: Option<String> = None;
        for item in batch {
            let (res, sid) = dispatch_jsonrpc_message(
                ctx.clone(),
                item.clone(),
                req_session_id.as_deref(),
            )
            .await;
            if sid.is_some() {
                created_sid = sid;
            }
            if let Some(val) = res {
                results.push(val);
            }
        }
        let body_opt = if results.is_empty() {
            None
        } else {
            Some(Value::Array(results))
        };
        (body_opt, created_sid)
    } else {
        dispatch_jsonrpc_message(ctx.clone(), parsed, req_session_id.as_deref()).await
    };

    let effective_sid = new_session_id.or(req_session_id);
    match response_payload {
        None => {
            let mut resp = StatusCode::ACCEPTED.into_response();
            if let Some(sid) = effective_sid {
                if let Ok(hv) = HeaderValue::from_str(&sid) {
                    resp.headers_mut().insert("mcp-session-id", hv);
                }
            }
            resp
        }
        Some(payload) => {
            let mut resp = Json(payload).into_response();
            resp.headers_mut()
                .insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
            if let Some(sid) = effective_sid {
                if let Ok(hv) = HeaderValue::from_str(&sid) {
                    resp.headers_mut().insert("mcp-session-id", hv);
                }
            }
            resp
        }
    }
}

/// Streamable HTTP `GET /mcp` 服务端保活流入口（兼容主动探测 SSE 的客户端）
async fn handle_mcp_get(
    State(ctx): State<Arc<McpHttpContext>>,
    headers: HeaderMap,
    Query(query): Query<AuthQuery>,
) -> Result<Sse<impl futures_util::Stream<Item = Result<Event, Infallible>>>, Response> {
    verify_mcp_auth(&ctx, &headers, &query)?;
    let stop_rx = ctx.sse_stop_tx.subscribe();
    let stream = futures_util::stream::unfold(stop_rx, |mut stop_rx| async move {
        if *stop_rx.borrow() {
            return None;
        }
        loop {
            tokio::select! {
                _ = stop_rx.changed() => {
                    if *stop_rx.borrow() {
                        return None;
                    }
                }
                _ = tokio::time::sleep(Duration::from_secs(25)) => {
                    return Some((Ok(Event::default().comment("keepalive")), stop_rx));
                }
            }
        }
    });
    Ok(Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(20)).text("ping")))
}

/// Streamable HTTP `DELETE /mcp` 会话注销入口
async fn handle_mcp_delete(
    State(ctx): State<Arc<McpHttpContext>>,
    headers: HeaderMap,
    Query(query): Query<AuthQuery>,
) -> Response {
    if let Err(resp) = verify_mcp_auth(&ctx, &headers, &query) {
        return resp;
    }
    if let Some(sid) = headers.get("mcp-session-id").and_then(|v| v.to_str().ok()) {
        let mut guard = ctx.inner.lock().unwrap();
        guard.sessions.remove(sid.trim());
    }
    StatusCode::NO_CONTENT.into_response()
}

/// RAII 守卫：确保旧版 SSE 客户端任意原因断开（含主动关闭 TCP 连接）时立即从会话表回收通道
struct SseClientGuard {
    ctx: Arc<McpHttpContext>,
    session_id: String,
}

impl Drop for SseClientGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.ctx.inner.lock() {
            guard.sse_clients.remove(&self.session_id);
        }
    }
}

/// 旧版 HTTP+SSE 传输入口 `GET /mcp/sse`
async fn handle_legacy_sse(
    State(ctx): State<Arc<McpHttpContext>>,
    headers: HeaderMap,
    Query(query): Query<AuthQuery>,
) -> Result<Sse<impl futures_util::Stream<Item = Result<Event, Infallible>>>, Response> {
    verify_mcp_auth(&ctx, &headers, &query)?;
    let session_id = generate_mcp_hex(16);
    let (tx, rx) = mpsc::unbounded_channel::<String>();
    {
        let mut guard = ctx.inner.lock().unwrap();
        guard.sse_clients.insert(session_id.clone(), tx);
    }

    let endpoint = match query.token.as_deref().filter(|t| !t.trim().is_empty()) {
        Some(tok) => format!("/mcp/message?sessionId={session_id}&token={tok}"),
        None => format!("/mcp/message?sessionId={session_id}"),
    };
    let stop_rx = ctx.sse_stop_tx.subscribe();
    let sse_guard = SseClientGuard {
        ctx: ctx.clone(),
        session_id,
    };

    let stream = futures_util::stream::unfold(
        (Some(endpoint), rx, stop_rx, sse_guard),
        |(mut initial_endpoint, mut rx, mut stop_rx, sse_guard)| async move {
            if let Some(ep) = initial_endpoint.take() {
                return Some((
                    Ok(Event::default().event("endpoint").data(ep)),
                    (None, rx, stop_rx, sse_guard),
                ));
            }
            if *stop_rx.borrow() {
                return None;
            }
            loop {
                tokio::select! {
                    _ = stop_rx.changed() => {
                        if *stop_rx.borrow() {
                            return None;
                        }
                    }
                    msg = rx.recv() => {
                        match msg {
                            Some(data) => {
                                return Some((
                                    Ok(Event::default().event("message").data(data)),
                                    (None, rx, stop_rx, sse_guard),
                                ));
                            }
                            None => return None,
                        }
                    }
                }
            }
        },
    );

    Ok(Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(15)).text("ping")))
}

/// 旧版 HTTP+SSE 消息提交端点 `POST /mcp/message?sessionId=...`
async fn handle_legacy_message(
    State(ctx): State<Arc<McpHttpContext>>,
    headers: HeaderMap,
    Query(query): Query<AuthQuery>,
    body: String,
) -> Response {
    if let Err(resp) = verify_mcp_auth(&ctx, &headers, &query) {
        return resp;
    }
    let Some(sid) = query.session_id.as_deref().filter(|s| !s.trim().is_empty()) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(jsonrpc_error(Value::Null, -32602, "缺少 sessionId 查询参数")),
        )
            .into_response();
    };
    // 先校验 SSE 会话存活，防止无效 sessionId 触发写操作
    let tx_opt = {
        let guard = ctx.inner.lock().unwrap();
        guard.sse_clients.get(sid).cloned()
    };
    let Some(tx) = tx_opt else {
        return (
            StatusCode::NOT_FOUND,
            Json(jsonrpc_error(Value::Null, -32004, "SSE 会话不存在或已断开")),
        )
            .into_response();
    };
    let parsed: Value = match serde_json::from_str(&body) {
        Ok(v) => v,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(jsonrpc_error(Value::Null, -32700, format!("JSON 解析失败: {e}"))),
            )
                .into_response();
        }
    };

    let (resp_opt, _) = dispatch_jsonrpc_message(ctx.clone(), parsed, Some(sid)).await;
    if let Some(resp_val) = resp_opt {
        if let Ok(serialized) = serde_json::to_string(&resp_val) {
            let _ = tx.send(serialized);
        }
    }
    StatusCode::ACCEPTED.into_response()
}

/// 构造 JSON-RPC 2.0 成功响应对象
fn jsonrpc_ok(id: Value, result: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result,
    })
}

/// 构造 JSON-RPC 2.0 错误响应对象
fn jsonrpc_error(id: Value, code: i64, message: impl Into<String>) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message.into(),
        }
    })
}

/// 构造 MCP `tools/call` 成功文本与结构化内容返回
fn tool_ok(payload: Value) -> Value {
    let text = serde_json::to_string_pretty(&payload).unwrap_or_else(|_| payload.to_string());
    json!({
        "content": [
            { "type": "text", "text": text }
        ],
        "structuredContent": payload,
        "isError": false,
    })
}

/// 构造 MCP `tools/call` 业务错误返回
fn tool_err(message: impl Into<String>) -> Value {
    let msg = message.into();
    json!({
        "content": [
            { "type": "text", "text": msg }
        ],
        "isError": true,
    })
}

/// 分发单条 JSON-RPC 2.0 协议消息
async fn dispatch_jsonrpc_message(
    ctx: Arc<McpHttpContext>,
    msg: Value,
    session_id: Option<&str>,
) -> (Option<Value>, Option<String>) {
    let Some(obj) = msg.as_object() else {
        return (
            Some(jsonrpc_error(Value::Null, -32600, "无效的 JSON-RPC 请求体")),
            None,
        );
    };
    let id_opt = obj.get("id").cloned();
    let Some(method) = obj.get("method").and_then(|v| v.as_str()) else {
        return match id_opt {
            Some(id) => (Some(jsonrpc_error(id, -32600, "缺少 method 字段")), None),
            None => (None, None),
        };
    };
    let params = obj.get("params").cloned().unwrap_or_else(|| json!({}));

    // 通知消息无 id，按协议无需返回响应体
    if id_opt.is_none() {
        return (None, None);
    }
    let id = id_opt.unwrap();

    match method {
        "initialize" => {
            let requested_ver = params
                .get("protocolVersion")
                .and_then(|v| v.as_str())
                .unwrap_or(DEFAULT_PROTOCOL_VERSION);
            let negotiated = match requested_ver {
                "2025-06-18" | "2025-03-26" | "2024-11-05" => requested_ver,
                _ => DEFAULT_PROTOCOL_VERSION,
            };
            let client_name = params
                .get("clientInfo")
                .and_then(|ci| ci.get("name"))
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "External Agent".to_string());
            let new_sid = session_id
                .map(|s| s.to_string())
                .unwrap_or_else(|| generate_mcp_hex(16));
            {
                let mut guard = ctx.inner.lock().unwrap();
                let now = now_ms();
                if guard.sessions.len() >= 128 {
                    guard.sessions.retain(|_, s| now.saturating_sub(s.last_seen_ms) < 86_400_000);
                }
                guard.sessions.insert(
                    new_sid.clone(),
                    McpSession {
                        client_name,
                        last_seen_ms: now,
                    },
                );
            }
            let result = json!({
                "protocolVersion": negotiated,
                "capabilities": {
                    "tools": {
                        "listChanged": false
                    }
                },
                "serverInfo": {
                    "name": "anchor",
                    "title": "Anchor（锚点）个人知识库与工作台",
                    "version": env!("CARGO_PKG_VERSION")
                },
                "instructions": "Anchor（锚点）是用户的个人知识库与工作台总控台（覆盖工作区知识库、所有已关联打开的外部项目文件夹/单文件、待办看板、项目、日程排期、灵感速记、桌面便签与周期复盘）。1) 沉淀实现计划、修复计划或文档时，调用 anchor_archive_doc：同一对话会话首次沉淀若未确定目录，先不传 confirmedRootId 让锚点返回可选目录列表供用户挑选；用户选定一次后，本会话后续沉淀请持续沿用同一 confirmedRootId 与 confirmedDir，仅在用户要求切换目录时再调 anchor_list_doc_targets 重选。2) 排版与生命周期规范：沉淀实现计划或修复计划建议在顶部附带简洁的 --- 属性头（title/type/date/status），正文中善用 - [ ] 实施清单、mermaid 流程图与 > [!NOTE] / > [!WARNING] 提示块（锚点原生渲染）；实施或修复完成后优先用 anchor_edit_doc 将实际改动与验证结果回写更新到原计划文档。3) 执行删除调用 anchor_delete_items 时，若返回 confirmation_required，必须立即停止工具调用并将待删清单完整展示给用户，等待用户在下一轮明确回复同意后再携带 confirmToken 重新提交，严禁代用户自动确认。4) 图片与附件入库规范：当用户发送图片并希望添加到待办、灵感或文档时，新建/更新待办或灵感可直接通过 anchor_upsert_tasks / anchor_notes 的 attachments 参数传入（优先传本机绝对路径 filePath 避免占用上下文，无本地路径时再传 dataBase64；网页链接附件传 url）；向知识库文档插图或给已有待办/灵感补图请调用 anchor_add_media（文档目标会自动按工作区 ../attachments/ 或外部文档同名 .assets/ 规则安全落盘，可选 insertMode=append 自动追加到文末或指定章节，或 insertMode=none 仅入库后配合 anchor_edit_doc 精准插入），严禁在文档正文直接写本机绝对路径。"
            });
            (Some(jsonrpc_ok(id, result)), Some(new_sid))
        }
        "ping" => (Some(jsonrpc_ok(id, json!({}))), None),
        "tools/list" => (Some(jsonrpc_ok(id, json!({ "tools": mcp_tool_definitions() }))), None),
        "resources/list" => (Some(jsonrpc_ok(id, json!({ "resources": [] }))), None),
        "prompts/list" => (Some(jsonrpc_ok(id, json!({ "prompts": [] }))), None),
        "tools/call" => {
            let Some(tool_name) = params.get("name").and_then(|v| v.as_str()) else {
                return (
                    Some(jsonrpc_error(id, -32602, "tools/call 缺少 name 参数")),
                    None,
                );
            };
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            let client_name = {
                let mut guard = ctx.inner.lock().unwrap();
                if let Some(sid) = session_id {
                    if let Some(s) = guard.sessions.get_mut(sid) {
                        s.last_seen_ms = now_ms();
                        s.client_name.clone()
                    } else {
                        "External Agent".to_string()
                    }
                } else {
                    "External Agent".to_string()
                }
            };
            let tool_name_owned = tool_name.to_string();
            let ctx_exec = ctx.clone();
            let call_res = tokio::task::spawn_blocking(move || {
                execute_mcp_tool(&ctx_exec, &client_name, &tool_name_owned, args)
            })
            .await;
            let result = match call_res {
                Ok(val) => val,
                Err(e) => tool_err(format!("执行工具失败: {e}")),
            };
            (Some(jsonrpc_ok(id, result)), None)
        }
        _ => (
            Some(jsonrpc_error(id, -32601, format!("不支持的协议方法: {method}"))),
            None,
        ),
    }
}

/// 返回 16 个高内聚 Anchor 领域 MCP 工具定义清单
fn mcp_tool_definitions() -> Vec<Value> {
    let attachment_item_schema = json!({
        "type": "object",
        "properties": {
            "filePath": { "type": "string", "description": "优先使用：本机图片或文件绝对路径（兼容 file:// 与 ~/），零上下文开销" },
            "dataBase64": { "type": "string", "description": "当无本地路径时传入：纯 Base64 或 data:<mime>;base64,... 数据" },
            "fileName": { "type": "string", "description": "可选：显示文件名（省略时自动从路径或二进制文件头推断）" },
            "mimeType": { "type": "string", "description": "可选：MIME 类型（省略时自动识别 PNG/JPG/GIF/WebP/BMP/AVIF 等）" },
            "url": { "type": "string", "description": "仅待办/灵感链接附件：http:// 或 https:// 网页链接" },
            "name": { "type": "string", "description": "可选：链接或附件展示名称" },
            "alt": { "type": "string", "description": "可选：仅文档插图时作为 Markdown 图片替代文字" }
        }
    });
    vec![
        json!({
            "name": "anchor_overview",
            "description": "获取 Anchor（锚点）当前工作台全局概览：今日日期、待办/逾期/灵感/便签统计、全部项目分类及色标、知识库全部根目录（含工作区知识库与全部已挂载外部项目文件夹/单文件及其在线状态）以及删除确认策略状态。",
            "inputSchema": {
                "type": "object",
                "properties": {}
            },
            "annotations": { "readOnlyHint": true }
        }),
        json!({
            "name": "anchor_search",
            "description": "跨 Anchor 全工作台毫秒检索（覆盖工作区知识库、全部在线外部挂载文档目录、待办、项目、灵感与桌面便签；不涉及剪贴板与截图）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "检索关键词" },
                    "scope": {
                        "type": "string",
                        "enum": ["all", "docs", "tasks", "notes", "stickies", "projects"],
                        "description": "检索范围，默认 all"
                    },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 50, "description": "每类最大返回数，默认 20" }
                },
                "required": ["query"]
            },
            "annotations": { "readOnlyHint": true }
        }),
        json!({
            "name": "anchor_list_doc_targets",
            "description": "列出 Anchor 中可用于沉淀新建文档的目录清单：置顶前 3 个最近常用目录，下方按工作区知识库与各个已挂载在线外部文件夹根分组列出子目录（自动过滤外部单文件根）。当用户要求选择或切换沉淀目录时调用。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "rootId": { "type": "string", "description": "可选：仅查看指定根（workspace 或外部根 ID）下的目录" },
                    "parentDir": { "type": "string", "description": "可选：展开指定父目录下的子目录" },
                    "maxDepth": { "type": "integer", "minimum": 1, "maximum": 6, "description": "最大展开层级，默认 3" }
                }
            },
            "annotations": { "readOnlyHint": true }
        }),
        json!({
            "name": "anchor_archive_doc",
            "description": "沉淀实现计划、修复计划、技术方案或笔记文档到 Anchor 知识库指定目录（支持工作区与已挂载外部文件夹）。规则：同一对话会话首次沉淀且未确定目录时，请不要传 confirmedRootId，工具会返回可选目录列表供用户选择；用户选定一次后，本会话后续沉淀请持续传入同一 confirmedRootId 与 confirmedDir 自动沿用，用户要求换目录时再重选。排版建议：计划文档顶部可使用 --- 属性头，正文善用 - [ ] 清单、mermaid 图表与 > [!NOTE]/[!WARNING] 提示块。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "title": { "type": "string", "description": "文档标题（自动派生安全 .md 文件名）" },
                    "content": { "type": "string", "description": "完整 Markdown 正文内容" },
                    "docType": {
                        "type": "string",
                        "enum": ["feature-plan", "bugfix-plan", "design", "research", "note"],
                        "description": "可选文档类型，便于生成清晰记录摘要"
                    },
                    "confirmedRootId": { "type": "string", "description": "用户已确认的目标根标识（workspace 或外部文件夹根 ID）；未选目录时请留空" },
                    "confirmedDir": { "type": "string", "description": "用户已确认的目标相对目录路径（根目录传空字符串 \"\"）" },
                    "createSubdir": { "type": "string", "description": "可选：在 confirmedDir 下顺手新建的子目录路径" },
                    "fileName": { "type": "string", "description": "可选：显式指定文件名（默认自动补全 .md）" },
                    "overwriteExisting": { "type": "boolean", "description": "若同名文件已存在是否覆写（覆写前自动存本地历史快照），默认 false" }
                },
                "required": ["title", "content"]
            },
            "annotations": { "readOnlyHint": false, "destructiveHint": false }
        }),
        json!({
            "name": "anchor_list_docs",
            "description": "列出指定知识库根（工作区 workspace 或任意已挂载外部文件夹/单文件根）下的全部文件夹、Markdown 文档与 PDF 文件。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "rootId": { "type": "string", "description": "根标识，默认 workspace" },
                    "dir": { "type": "string", "description": "可选：仅列出指定相对目录前缀下的条目" },
                    "includeDirs": { "type": "boolean", "description": "是否包含文件夹节点，默认 true" }
                }
            },
            "annotations": { "readOnlyHint": true }
        }),
        json!({
            "name": "anchor_read_doc",
            "description": "读取 Anchor 工作区或已挂载外部根（含外部单文件根）中的 Markdown 文档，支持全文读取或按章节标题/行号区间分段读取。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "rootId": { "type": "string", "description": "根标识，默认 workspace" },
                    "relPath": { "type": "string", "description": "文档相对路径（外部单文件根可省略）" },
                    "heading": { "type": "string", "description": "可选：仅提取包含该关键词的章节及其下级内容" },
                    "startLine": { "type": "integer", "minimum": 1, "description": "可选：起始行号（1-based）" },
                    "endLine": { "type": "integer", "minimum": 1, "description": "可选：结束行号（1-based，含）" }
                }
            },
            "annotations": { "readOnlyHint": true }
        }),
        json!({
            "name": "anchor_edit_doc",
            "description": "修改 Anchor 工作区或已挂载外部根（含外部单文件根）中的 Markdown 文档：支持全文覆写(overwrite)、文末或指定章节后追加(append)、或精确文本替换(replace)。每次修改前强制留存单篇本地历史快照以便一键回滚。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "rootId": { "type": "string", "description": "根标识，默认 workspace" },
                    "relPath": { "type": "string", "description": "文档相对路径（外部单文件根可省略）" },
                    "mode": {
                        "type": "string",
                        "enum": ["overwrite", "append", "replace"],
                        "description": "修改模式：overwrite 全文更新 / append 追加 / replace 精确替换"
                    },
                    "content": { "type": "string", "description": "overwrite 或 append 模式下的 Markdown 内容" },
                    "heading": { "type": "string", "description": "可选：append 模式下定位到指定标题章节末尾追加" },
                    "target": { "type": "string", "description": "replace 模式下待匹配的精确原文片段" },
                    "replacement": { "type": "string", "description": "replace 模式下的替换内容" },
                    "replaceAll": { "type": "boolean", "description": "replace 模式是否替换全部匹配项，默认 false" }
                },
                "required": ["mode"]
            },
            "annotations": { "readOnlyHint": false, "destructiveHint": false }
        }),
        json!({
            "name": "anchor_organize_doc",
            "description": "在指定知识库根（工作区或外部文件夹根）内新建文件夹，或重命名/移动文档与文件夹（工作区自动更新站内相对链接，外部根默认连带移动同名 .assets 图片文件夹）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["create_folder", "rename_or_move"] },
                    "rootId": { "type": "string", "description": "根标识，默认 workspace" },
                    "path": { "type": "string", "description": "create_folder 时的目标文件夹相对路径" },
                    "oldPath": { "type": "string", "description": "rename_or_move 时的原相对路径" },
                    "newPath": { "type": "string", "description": "rename_or_move 时的新相对路径" },
                    "moveAssets": { "type": "boolean", "description": "外部文档改名移动时是否同时搬移同名 .assets/ 目录，默认 true" }
                },
                "required": ["action"]
            },
            "annotations": { "readOnlyHint": false, "destructiveHint": false }
        }),
        json!({
            "name": "anchor_list_tasks",
            "description": "查询 Anchor 中的待办列表、任务看板与日程排期，支持按预设视图、日期区间、看板四态、项目与优先级过滤。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "view": {
                        "type": "string",
                        "enum": ["today", "overdue", "week", "month", "unscheduled", "all", "done"],
                        "description": "预设筛选视图，默认 all"
                    },
                    "startDate": { "type": "string", "description": "可选：排期查询起始日期 YYYY-MM-DD" },
                    "endDate": { "type": "string", "description": "可选：排期查询结束日期 YYYY-MM-DD" },
                    "status": { "type": "string", "enum": ["todo", "doing", "confirm", "done"] },
                    "projectId": { "type": "string" },
                    "projectName": { "type": "string", "description": "可选：按项目名称模糊/精确匹配过滤" },
                    "prio": { "type": "integer", "minimum": 1, "maximum": 4 },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 200, "description": "最多返回条数，默认 100" }
                }
            },
            "annotations": { "readOnlyHint": true }
        }),
        json!({
            "name": "anchor_upsert_tasks",
            "description": "单条或批量新建/更新 Anchor 待办任务与日程排期（支持统一 Markdown 正文含 - [ ] 子清单、首行自动派生标题、四态流转 todo/doing/confirm/done、1~4 级优先级、项目匹配、起止日期与具体 HH:MM 时间段，以及直接附加图片、本地文件或网页链接 attachments）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tasks": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 50,
                        "items": {
                            "type": "object",
                            "properties": {
                                "id": { "type": "string", "description": "省略表示新建；传入已有任务 ID 表示更新" },
                                "note": { "type": "string", "description": "统一 Markdown 正文（首行自动作为摘要标题，可含 - [ ] 子清单）" },
                                "title": { "type": "string", "description": "可选显式标题（若已提供 note 可省略）" },
                                "prio": { "type": "integer", "minimum": 1, "maximum": 4, "description": "优先级 1(最高)~4(最低)，默认 2" },
                                "status": { "type": "string", "enum": ["todo", "doing", "confirm", "done"] },
                                "done": { "type": "boolean" },
                                "due": { "type": "string", "description": "截止/排期结束日期 YYYY-MM-DD，空串表示取消排期" },
                                "startDate": { "type": "string", "description": "跨天排期开始日期 YYYY-MM-DD" },
                                "startTime": { "type": "string", "description": "时段开始 HH:MM" },
                                "endTime": { "type": "string", "description": "时段结束 HH:MM（须晚于 startTime）" },
                                "projectId": { "type": "string" },
                                "projectName": { "type": "string", "description": "可选：按项目名自动匹配已有项目 ID" },
                                "attachments": {
                                    "type": "array",
                                    "maxItems": 20,
                                    "description": "可选：附加图片、本地文件或网页链接列表（更新已有任务时默认安全追加）",
                                    "items": attachment_item_schema.clone()
                                },
                                "attachmentMode": {
                                    "type": "string",
                                    "enum": ["append", "replace"],
                                    "description": "可选：仅更新已有任务时生效，默认 append（追加保留原附件）；传 replace 替换为新附件列表"
                                }
                            }
                        }
                    }
                },
                "required": ["tasks"]
            },
            "annotations": { "readOnlyHint": false, "destructiveHint": false }
        }),
        json!({
            "name": "anchor_upsert_project",
            "description": "新建或更新 Anchor 项目分类（纯分类名称与 8 色色标）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": { "type": "string", "description": "省略表示新建；传入已有 ID 表示更新" },
                    "name": { "type": "string", "description": "项目名称" },
                    "color": {
                        "type": "string",
                        "enum": ["blue", "indigo", "purple", "pink", "orange", "green", "teal", "slate"],
                        "description": "项目色标，默认 blue"
                    }
                },
                "required": ["name"]
            },
            "annotations": { "readOnlyHint": false, "destructiveHint": false }
        }),
        json!({
            "name": "anchor_notes",
            "description": "管理 Anchor 灵感速记：查询灵感（支持标签/关键词过滤）、新建灵感、更新灵感（支持附带图片、本地文件或链接附件 attachments）、或将指定灵感一键转为今日待办。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["list", "create", "update", "convert_to_task"] },
                    "id": { "type": "string", "description": "update 或 convert_to_task 时的灵感 ID" },
                    "text": { "type": "string", "description": "灵感 Markdown 正文" },
                    "tags": { "type": "array", "items": { "type": "string" }, "description": "最多 6 个标签" },
                    "attachments": {
                        "type": "array",
                        "maxItems": 20,
                        "description": "可选：create/update 时附加的图片、本地文件或网页链接列表",
                        "items": attachment_item_schema.clone()
                    },
                    "attachmentMode": {
                        "type": "string",
                        "enum": ["append", "replace"],
                        "description": "可选：仅 update 生效，默认 append 安全追加"
                    },
                    "query": { "type": "string", "description": "list 模式关键词过滤" },
                    "tag": { "type": "string", "description": "list 模式按标签过滤" },
                    "due": { "type": "string", "description": "convert_to_task 时的截止日期，默认今日" },
                    "prio": { "type": "integer", "minimum": 1, "maximum": 4 },
                    "projectId": { "type": "string" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 200 }
                },
                "required": ["action"]
            },
            "annotations": { "readOnlyHint": false, "destructiveHint": false }
        }),
        json!({
            "name": "anchor_stickies",
            "description": "管理 Anchor 独立桌面便签：列出历史便签、新建/更新便签（支持设 6 色、跨全屏置顶 pinned，并可选立即在桌面弹出独立便签小窗 openOnDesktop=true）或收起指定桌面便签小窗。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["list", "create", "update", "close_window"] },
                    "id": { "type": "string", "description": "update 或 close_window 时的便签 ID" },
                    "content": { "type": "string", "description": "便签 Markdown 内容" },
                    "color": { "type": "string", "enum": ["yellow", "blue", "green", "pink", "purple", "graphite"] },
                    "pinned": { "type": "boolean", "description": "是否独立置顶，默认 true" },
                    "autoOpen": { "type": "boolean", "description": "启动 Anchor 时是否自动弹出，默认 false" },
                    "openOnDesktop": { "type": "boolean", "description": "创建或更新后是否立即在桌面弹出/聚焦独立小窗" }
                },
                "required": ["action"]
            },
            "annotations": { "readOnlyHint": false, "destructiveHint": false }
        }),
        json!({
            "name": "anchor_review_summary",
            "description": "按日/周/月/年或自定义日期区间获取 Anchor 复盘结构化数据（完成率、已完成/新建/逾期顺延任务、项目与优先级分布、期内新增灵感与知识库文档），供生成周期复盘报告。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "range": { "type": "string", "enum": ["day", "week", "month", "year", "custom"] },
                    "date": { "type": "string", "description": "锚点日期 YYYY-MM-DD（默认今日）" },
                    "startDate": { "type": "string", "description": "range=custom 时的开始日期 YYYY-MM-DD" },
                    "endDate": { "type": "string", "description": "range=custom 时的结束日期 YYYY-MM-DD" }
                },
                "required": ["range"]
            },
            "annotations": { "readOnlyHint": true }
        }),
        json!({
            "name": "anchor_add_media",
            "description": "向 Anchor 知识库文档插图，或向已有待办/灵感追加图片、本地文件或网页链接附件。文档目标专注常见位图图片（PNG/JPG/GIF/WebP/BMP/AVIF），自动按工作区 attachments/（按文档深度算 ../attachments/...）或外部文档同名 .assets/ 规则落盘；支持 insertMode=append（自动追加到文末或指定 heading 章节并留存历史快照）与 insertMode=none（仅入库返回可直接写入正文的相对路径与 Markdown 片段）。优先传本机绝对路径 filePath，无本地路径时再传 dataBase64。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "target": {
                        "type": "string",
                        "enum": ["doc", "task", "note"],
                        "description": "目标对象：doc 知识库文档 / task 待办任务 / note 灵感速记"
                    },
                    "id": { "type": "string", "description": "target=task 或 note 时的记录 ID" },
                    "rootId": { "type": "string", "description": "target=doc 时的知识库根标识，默认 workspace" },
                    "relPath": { "type": "string", "description": "target=doc 时的文档相对路径（外部单文件根可省略）" },
                    "insertMode": {
                        "type": "string",
                        "enum": ["append", "none"],
                        "description": "仅 target=doc 生效，默认 append（自动插入文档并留快照）；传 none 仅落盘返回相对路径与 Markdown 片段"
                    },
                    "heading": { "type": "string", "description": "可选：target=doc 且 insertMode=append 时定位到指定章节标题末尾插入" },
                    "items": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 20,
                        "description": "批量媒体/附件列表（未传 items 时可直接用顶层 filePath / dataBase64 / url 单项快捷字段）",
                        "items": attachment_item_schema
                    },
                    "filePath": { "type": "string", "description": "单项快捷参数：本机图片或文件绝对路径（兼容 file:// 与 ~/）" },
                    "dataBase64": { "type": "string", "description": "单项快捷参数：纯 Base64 或 data:<mime>;base64,... 数据" },
                    "fileName": { "type": "string", "description": "单项快捷参数：可选显示文件名" },
                    "mimeType": { "type": "string", "description": "单项快捷参数：可选 MIME 类型" },
                    "alt": { "type": "string", "description": "单项快捷参数：文档插图时的替代文字" },
                    "url": { "type": "string", "description": "单项快捷参数：仅 task/note 链接附件 http(s) URL" },
                    "name": { "type": "string", "description": "单项快捷参数：链接或附件展示名称" }
                },
                "required": ["target"]
            },
            "annotations": { "readOnlyHint": false, "destructiveHint": false }
        }),
        json!({
            "name": "anchor_delete_items",
            "description": "统一批量删除 Anchor 内容（支持工作区与外部挂载根文档/文件夹、待办、项目、灵感、桌面便签；文档移入系统回收站，其余保留 3 天软删除保护）。若用户在设置中开启了删除二次确认，首次调用将返回待删清单与一次性 confirmToken，智能体必须立即停止调用并征求用户明确同意，待用户下一轮确认后再携带相同 items 与 confirmToken 提交。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "items": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 50,
                        "items": {
                            "type": "object",
                            "properties": {
                                "kind": { "type": "string", "enum": ["doc", "task", "project", "note", "sticky"] },
                                "id": { "type": "string", "description": "task / project / note / sticky 的记录 ID" },
                                "rootId": { "type": "string", "description": "doc 所属根标识，默认 workspace" },
                                "relPath": { "type": "string", "description": "doc 的相对路径（外部单文件根可省略）" },
                                "deleteProjectTasks": { "type": "boolean", "description": "仅 kind=project 有效：是否连同项目下待办一起软删除，默认 false（仅解绑保留待办）" }
                            },
                            "required": ["kind"]
                        }
                    },
                    "confirmToken": { "type": "string", "description": "二次确认阶段传入：由上一次调用返回并经用户明确同意后的一次性确认码" }
                },
                "required": ["items"]
            },
            "annotations": { "readOnlyHint": false, "destructiveHint": true }
        }),
    ]
}

// ================= 核心领域工具执行 =================

/// 统一路由执行单个 MCP 工具
fn execute_mcp_tool(ctx: &McpHttpContext, client_name: &str, tool_name: &str, args: Value) -> Value {
    match tool_name {
        "anchor_overview" => handle_overview(ctx),
        "anchor_search" => handle_search(ctx, args),
        "anchor_list_doc_targets" => handle_list_doc_targets(ctx, args),
        "anchor_archive_doc" => handle_archive_doc(ctx, client_name, args),
        "anchor_list_docs" => handle_list_docs(ctx, args),
        "anchor_read_doc" => handle_read_doc(ctx, args),
        "anchor_edit_doc" => handle_edit_doc(ctx, client_name, args),
        "anchor_organize_doc" => handle_organize_doc(ctx, client_name, args),
        "anchor_list_tasks" => handle_list_tasks(ctx, args),
        "anchor_upsert_tasks" => handle_upsert_tasks(ctx, client_name, args),
        "anchor_upsert_project" => handle_upsert_project(ctx, client_name, args),
        "anchor_notes" => handle_notes(ctx, client_name, args),
        "anchor_stickies" => handle_stickies(ctx, client_name, args),
        "anchor_review_summary" => handle_review_summary(ctx, args),
        "anchor_add_media" => handle_add_media(ctx, client_name, args),
        "anchor_delete_items" => handle_delete_items(ctx, client_name, args),
        _ => tool_err(format!("未知的 Anchor 工具: {tool_name}")),
    }
}

/// 记录一条本机审计日志并异步通知设置页刷新
fn record_audit(
    ctx: &McpHttpContext,
    client_name: &str,
    tool: &str,
    action: &str,
    summary: String,
    target_view: Option<&str>,
    target_root_id: Option<String>,
    target_path: Option<String>,
) {
    let entry = McpAuditEntry {
        id: format!("mcp-{}", generate_mcp_hex(6)),
        timestamp: now_ms(),
        client_name: client_name.to_string(),
        tool: tool.to_string(),
        action: action.to_string(),
        summary,
        target_view: target_view.map(|s| s.to_string()),
        target_root_id,
        target_path,
    };
    let status = {
        let mut guard = ctx.inner.lock().unwrap();
        guard.audit_logs.insert(0, entry);
        guard.audit_logs.truncate(MAX_AUDIT_LOGS);
        save_audit_logs_to_disk(&ctx.hooks.cache_dir, &guard.audit_logs);
        snapshot_status_locked(&guard)
    };
    (ctx.hooks.on_status_change)(status);
}

/// 获取今日日期字符串（YYYY-MM-DD）
fn today_str() -> String {
    Local::now().format("%Y-%m-%d").to_string()
}

/// 将前端/协议传入的可选 rootId 归一化（`None` / `""` / `"workspace"` 统一视作工作区知识库）
fn normalize_root_id_opt(raw: Option<&str>) -> Option<&str> {
    let trimmed = raw.map(|s| s.trim()).filter(|s| !s.is_empty());
    match trimmed {
        None | Some(WORKSPACE_ROOT_ID) => None,
        Some(ext) => Some(ext),
    }
}

/// 解析知识库根并同时返回可读名称与规范根标识
fn resolve_named_doc_root(
    cfg: &AppConfig,
    raw_root_id: Option<&str>,
) -> Result<(ResolvedDocRoot, String, String), String> {
    let opt = normalize_root_id_opt(raw_root_id);
    let resolved = resolve_doc_root(cfg, opt)?;
    let (canonical_id, display_name) = match &resolved {
        ResolvedDocRoot::Workspace { .. } => {
            (WORKSPACE_ROOT_ID.to_string(), "工作区知识库".to_string())
        }
        ResolvedDocRoot::ExternalFolder { id, .. } | ResolvedDocRoot::ExternalFile { id, .. } => {
            let name = list_doc_roots(cfg)
                .into_iter()
                .find(|r| r.id == *id)
                .map(|r| r.name)
                .unwrap_or_else(|| id.clone());
            (id.clone(), name)
        }
    };
    Ok((resolved, canonical_id, display_name))
}

/// 读取分片 JSON 数组（与桌面工作区共享同一分片磁盘契约）
fn read_shard_array(data_dir: &Path, filename: &str) -> Result<Vec<Value>, String> {
    let full = data_dir.join(filename);
    if !full.is_file() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(&full).map_err(|e| format!("读取 {filename} 失败: {e}"))?;
    let val: Value =
        serde_json::from_str(&raw).map_err(|e| format!("解析 {filename} 失败: {e}"))?;
    Ok(val.as_array().cloned().unwrap_or_default())
}

/// 原子写回分片 JSON 数组并记录自写追踪防监听器误触发
fn write_shard_array(
    data_dir: &Path,
    filename: &str,
    items: &[Value],
    tracker: &SelfWriteTracker,
) -> Result<(), String> {
    let pretty = serde_json::to_string_pretty(&Value::Array(items.to_vec()))
        .map_err(|e| format!("序列化 {filename} 失败: {e}"))?;
    let _ = ensure_daily_snapshot(data_dir);
    let full = data_dir.join(filename);
    tracker.record(&full);
    atomic_write_text(&full, &(pretty + "\n"))?;
    tracker.record(&full);
    Ok(())
}

/// 判断记录是否处于活跃态（未标记 deletedAt）
fn is_record_active(item: &Value) -> bool {
    item.get("deletedAt").map(|v| v.is_null()).unwrap_or(true)
}

/// 从任务正文首行派生纯文本摘要标题
fn derive_task_title(note: &str) -> String {
    for raw_line in note.lines() {
        let mut s = raw_line.trim().trim_start_matches('#').trim();
        for prefix in ["- [ ] ", "- [x] ", "- [X] ", "* [ ] ", "* [x] ", "- ", "* ", "> "] {
            if let Some(rest) = s.strip_prefix(prefix) {
                s = rest.trim();
                break;
            }
        }
        let cleaned = s.replace("**", "").replace("__", "").replace('`', "");
        let collapsed: String = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
        if !collapsed.is_empty() {
            return collapsed.chars().take(140).collect();
        }
    }
    String::new()
}

/// 校验 HH:MM 格式时间并返回分钟数
fn parse_hhmm_minutes(raw: &str) -> Option<u16> {
    let bytes = raw.as_bytes();
    if bytes.len() != 5 || bytes[2] != b':' {
        return None;
    }
    let hh = raw[0..2].parse::<u16>().ok()?;
    let mm = raw[3..5].parse::<u16>().ok()?;
    if hh <= 23 && mm <= 59 {
        Some(hh * 60 + mm)
    } else {
        None
    }
}

/// 校验起止时段合法性（双非空时要求结束时间晚于开始时间）
fn validate_time_range(start_time: Option<&str>, end_time: Option<&str>) -> Result<(), String> {
    let st = start_time.filter(|s| !s.is_empty());
    let et = end_time.filter(|s| !s.is_empty());
    if let Some(s) = st {
        if parse_hhmm_minutes(s).is_none() {
            return Err("开始时间格式无效，应为 HH:MM".to_string());
        }
    }
    if let Some(e) = et {
        if parse_hhmm_minutes(e).is_none() {
            return Err("结束时间格式无效，应为 HH:MM".to_string());
        }
    }
    if let (Some(s), Some(e)) = (st, et) {
        if parse_hhmm_minutes(e) <= parse_hhmm_minutes(s) {
            return Err("结束时间必须晚于开始时间".to_string());
        }
    }
    Ok(())
}

/// 校验 YYYY-MM-DD 日期格式合法性
fn validate_date_str(raw: &str) -> Result<(), String> {
    if raw.is_empty() {
        return Ok(());
    }
    NaiveDate::parse_from_str(raw, "%Y-%m-%d")
        .map(|_| ())
        .map_err(|_| format!("日期格式无效（应为 YYYY-MM-DD）：{raw}"))
}

/// 归一化项目色标
fn valid_project_color(raw: &str) -> Option<&'static str> {
    match raw {
        "blue" => Some("blue"),
        "indigo" => Some("indigo"),
        "purple" => Some("purple"),
        "pink" => Some("pink"),
        "orange" => Some("orange"),
        "green" => Some("green"),
        "teal" => Some("teal"),
        "slate" => Some("slate"),
        _ => None,
    }
}

/// 归一化看板四态
fn valid_task_status(raw: &str) -> Option<&'static str> {
    match raw {
        "todo" => Some("todo"),
        "doing" => Some("doing"),
        "confirm" => Some("confirm"),
        "done" => Some("done"),
        _ => None,
    }
}

/// 归一化灵感标签列表（最多 6 个、去重去前导 `#`）
fn normalize_note_tags(raw: Vec<String>) -> Vec<String> {
    let mut out = Vec::new();
    for tag in raw {
        let clean = tag.trim().trim_start_matches('#').trim().to_string();
        if !clean.is_empty() && !out.contains(&clean) {
            out.push(clean);
            if out.len() >= 6 {
                break;
            }
        }
    }
    out
}

/// 1. `anchor_overview`
fn handle_overview(ctx: &McpHttpContext) -> Value {
    let cfg = (ctx.hooks.config_provider)();
    let data_dir = cfg.active_data_dir();
    let today = today_str();
    let ws = match load_workspace(&data_dir) {
        Ok(w) => w,
        Err(e) => return tool_err(format!("读取工作区失败: {e}")),
    };

    let active_tasks: Vec<&Value> = ws
        .tasks
        .as_array()
        .map(|arr| arr.iter().filter(|v| is_record_active(v)).collect())
        .unwrap_or_default();
    let mut open_count = 0usize;
    let mut today_count = 0usize;
    let mut overdue_count = 0usize;
    let mut done_count = 0usize;
    for t in &active_tasks {
        let done = t.get("done").and_then(|v| v.as_bool()).unwrap_or(false)
            || t.get("status").and_then(|v| v.as_str()) == Some("done");
        if done {
            done_count += 1;
            continue;
        }
        open_count += 1;
        let due = t.get("due").and_then(|v| v.as_str()).unwrap_or("");
        let start = t.get("startDate").and_then(|v| v.as_str()).unwrap_or("");
        if !due.is_empty() && due < today.as_str() {
            overdue_count += 1;
        } else if due == today.as_str()
            || (!start.is_empty() && !due.is_empty() && start <= today.as_str() && today.as_str() <= due)
        {
            today_count += 1;
        }
    }

    let projects: Vec<Value> = ws
        .projects
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter(|v| is_record_active(v))
                .map(|p| {
                    json!({
                        "id": p.get("id").and_then(|v| v.as_str()).unwrap_or(""),
                        "name": p.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                        "color": p.get("color").and_then(|v| v.as_str()).unwrap_or("blue"),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let notes_count = ws
        .notes
        .as_array()
        .map(|arr| arr.iter().filter(|v| is_record_active(v)).count())
        .unwrap_or(0);
    let stickies_count = ws
        .stickies
        .as_array()
        .map(|arr| arr.iter().filter(|v| is_record_active(v)).count())
        .unwrap_or(0);

    let mut doc_roots = vec![json!({
        "rootId": WORKSPACE_ROOT_ID,
        "name": "工作区知识库",
        "kind": "workspace",
        "available": true,
    })];
    for r in list_doc_roots(&cfg) {
        doc_roots.push(json!({
            "rootId": r.id,
            "name": r.name,
            "kind": r.kind,
            "available": r.available,
            "fileRelPath": r.file_rel_path,
        }));
    }

    tool_ok(json!({
        "today": today,
        "confirmDeleteEnabled": cfg.mcp_confirm_delete,
        "counts": {
            "tasksOpen": open_count,
            "tasksToday": today_count,
            "tasksOverdue": overdue_count,
            "tasksDone": done_count,
            "projects": projects.len(),
            "notes": notes_count,
            "stickies": stickies_count,
        },
        "projects": projects,
        "docRoots": doc_roots,
    }))
}

/// 2. `anchor_search`
fn handle_search(ctx: &McpHttpContext, args: Value) -> Value {
    let query = args
        .get("query")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if query.is_empty() {
        return tool_err("query 检索关键词不能为空");
    }
    let scope = args.get("scope").and_then(|v| v.as_str()).unwrap_or("all");
    let limit = args
        .get("limit")
        .and_then(|v| v.as_u64())
        .unwrap_or(20)
        .clamp(1, 50) as usize;
    let q_lower = query.to_lowercase();
    let cfg = (ctx.hooks.config_provider)();
    let data_dir = cfg.active_data_dir();

    let mut out = serde_json::Map::new();
    out.insert("query".into(), json!(query));

    if scope == "all" || scope == "docs" {
        let mut doc_hits: Vec<(u16, u64, Value)> = Vec::new();
        if let Ok(ws_root) = resolve_doc_root(&cfg, None) {
            if let Ok(hits) = search_docs_in_root(&ws_root, &query, limit) {
                for h in hits {
                    doc_hits.push((
                        h.score,
                        h.updated_at,
                        json!({
                            "rootId": WORKSPACE_ROOT_ID,
                            "rootName": "工作区知识库",
                            "relPath": h.rel_path,
                            "name": h.name,
                            "snippet": h.snippet,
                            "updatedAt": h.updated_at,
                        }),
                    ));
                }
            }
        }
        for info in list_doc_roots(&cfg) {
            if !info.available {
                continue;
            }
            if let Ok(ext_root) = resolve_doc_root(&cfg, Some(&info.id)) {
                if let Ok(hits) = search_docs_in_root(&ext_root, &query, limit) {
                    for h in hits {
                        doc_hits.push((
                            h.score,
                            h.updated_at,
                            json!({
                                "rootId": info.id,
                                "rootName": info.name,
                                "relPath": h.rel_path,
                                "name": h.name,
                                "snippet": h.snippet,
                                "updatedAt": h.updated_at,
                            }),
                        ));
                    }
                }
            }
        }
        doc_hits.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
        let top_docs: Vec<Value> = doc_hits.into_iter().take(limit).map(|x| x.2).collect();
        out.insert("docs".into(), Value::Array(top_docs));
    }

    if scope != "docs" {
        let ws = match load_workspace(&data_dir) {
            Ok(w) => w,
            Err(e) => return tool_err(format!("读取工作区失败: {e}")),
        };
        if scope == "all" || scope == "tasks" {
            let hits: Vec<Value> = ws
                .tasks
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter(|v| is_record_active(v))
                        .filter(|t| {
                            let title = t.get("title").and_then(|v| v.as_str()).unwrap_or("");
                            let note = t.get("note").and_then(|v| v.as_str()).unwrap_or("");
                            title.to_lowercase().contains(&q_lower)
                                || note.to_lowercase().contains(&q_lower)
                        })
                        .take(limit)
                        .cloned()
                        .collect()
                })
                .unwrap_or_default();
            out.insert("tasks".into(), Value::Array(hits));
        }
        if scope == "all" || scope == "projects" {
            let hits: Vec<Value> = ws
                .projects
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter(|v| is_record_active(v))
                        .filter(|p| {
                            p.get("name")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_lowercase()
                                .contains(&q_lower)
                        })
                        .take(limit)
                        .cloned()
                        .collect()
                })
                .unwrap_or_default();
            out.insert("projects".into(), Value::Array(hits));
        }
        if scope == "all" || scope == "notes" {
            let hits: Vec<Value> = ws
                .notes
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter(|v| is_record_active(v))
                        .filter(|n| {
                            let text = n.get("text").and_then(|v| v.as_str()).unwrap_or("");
                            let tags_hit = n
                                .get("tags")
                                .and_then(|v| v.as_array())
                                .map(|tags| {
                                    tags.iter().any(|tg| {
                                        tg.as_str()
                                            .unwrap_or("")
                                            .to_lowercase()
                                            .contains(&q_lower)
                                    })
                                })
                                .unwrap_or(false);
                            text.to_lowercase().contains(&q_lower) || tags_hit
                        })
                        .take(limit)
                        .cloned()
                        .collect()
                })
                .unwrap_or_default();
            out.insert("notes".into(), Value::Array(hits));
        }
        if scope == "all" || scope == "stickies" {
            let hits: Vec<Value> = ws
                .stickies
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter(|v| is_record_active(v))
                        .filter(|st| {
                            st.get("content")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_lowercase()
                                .contains(&q_lower)
                        })
                        .take(limit)
                        .cloned()
                        .collect()
                })
                .unwrap_or_default();
            out.insert("stickies".into(), Value::Array(hits));
        }
    }

    tool_ok(Value::Object(out))
}

/// 收集指定文件夹根下可见子目录列表（含根目录 `""`）
fn collect_folder_dirs(
    root: &ResolvedDocRoot,
    parent_dir: Option<&str>,
    max_depth: usize,
) -> Vec<String> {
    let parent_norm = parent_dir
        .map(|s| s.trim().replace('\\', "/").trim_matches('/').to_string())
        .filter(|s| !s.is_empty());
    let mut dirs: BTreeSet<String> = BTreeSet::new();
    match &parent_norm {
        Some(p) => {
            dirs.insert(p.clone());
        }
        None => {
            dirs.insert(String::new());
        }
    }
    if let Ok((entries, _)) = list_docs_tree_in_root(root) {
        for entry in entries {
            if !entry.is_dir {
                continue;
            }
            let rel = entry.rel_path.trim_matches('/');
            if rel.is_empty() {
                continue;
            }
            if let Some(ref p) = parent_norm {
                let prefix = format!("{p}/");
                if rel != p && !rel.starts_with(&prefix) {
                    continue;
                }
                let sub = rel.strip_prefix(&prefix).unwrap_or("");
                let sub_depth = if sub.is_empty() {
                    0
                } else {
                    sub.split('/').count()
                };
                if sub_depth <= max_depth {
                    dirs.insert(rel.to_string());
                }
            } else {
                let depth = rel.split('/').count();
                if depth <= max_depth {
                    dirs.insert(rel.to_string());
                }
            }
        }
    }
    dirs.into_iter().collect()
}

/// 构造可选沉淀目录载荷（置顶前 3 个最近常用目录 + 工作区与各在线外部文件夹根）
fn build_doc_targets_payload(
    cfg: &AppConfig,
    filter_root_id: Option<&str>,
    parent_dir: Option<&str>,
    max_depth: usize,
) -> Value {
    let ext_infos = list_doc_roots(cfg);
    let mut root_name_map: HashMap<String, String> = HashMap::new();
    root_name_map.insert(WORKSPACE_ROOT_ID.to_string(), "工作区知识库".to_string());
    for info in &ext_infos {
        if info.kind == "folder" && info.available {
            root_name_map.insert(info.id.clone(), info.name.clone());
        }
    }

    // 仅展示当前仍然有效且目录真实存在的前 3 条最近常用目录
    let mut recent_out: Vec<Value> = Vec::new();
    for rec in &cfg.mcp_recent_dirs {
        if recent_out.len() >= 3 {
            break;
        }
        let Some(root_name) = root_name_map.get(&rec.root_id) else {
            continue;
        };
        let opt = normalize_root_id_opt(Some(&rec.root_id));
        let Ok(resolved) = resolve_doc_root(cfg, opt) else {
            continue;
        };
        if matches!(resolved, ResolvedDocRoot::ExternalFile { .. }) {
            continue;
        }
        let clean_dir = rec.rel_dir.trim_matches('/');
        let dir_exists = if clean_dir.is_empty() {
            true
        } else {
            resolved
                .base_dir()
                .join(clean_dir.replace('/', std::path::MAIN_SEPARATOR_STR))
                .is_dir()
        };
        if !dir_exists {
            continue;
        }
        let display_path = if clean_dir.is_empty() {
            format!("{root_name} /（根目录）")
        } else {
            format!("{root_name} / {clean_dir}")
        };
        recent_out.push(json!({
            "rootId": rec.root_id,
            "rootName": root_name,
            "relDir": clean_dir,
            "displayPath": display_path,
        }));
    }

    let filter_norm = filter_root_id
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());

    let mut roots_out: Vec<Value> = Vec::new();
    if filter_norm.is_none() || filter_norm == Some(WORKSPACE_ROOT_ID) {
        if let Ok(ws_root) = resolve_doc_root(cfg, None) {
            let dirs = collect_folder_dirs(&ws_root, parent_dir, max_depth);
            roots_out.push(json!({
                "rootId": WORKSPACE_ROOT_ID,
                "name": "工作区知识库",
                "kind": "workspace",
                "directories": dirs,
            }));
        }
    }
    for info in &ext_infos {
        if info.kind != "folder" || !info.available {
            continue;
        }
        if let Some(target) = filter_norm {
            if target != info.id {
                continue;
            }
        }
        if let Ok(ext_root) = resolve_doc_root(cfg, Some(&info.id)) {
            let dirs = collect_folder_dirs(&ext_root, parent_dir, max_depth);
            roots_out.push(json!({
                "rootId": info.id,
                "name": info.name,
                "kind": "externalFolder",
                "directories": dirs,
            }));
        }
    }

    json!({
        "recentDirs": recent_out,
        "roots": roots_out,
        "note": "列表仅包含工作区知识库与已挂载在线外部文件夹根（外部单文件根不可新建文档，如需更新外部单文件请调用 anchor_edit_doc）。支持直接选择以上目录，或在选定目录下通过 createSubdir 顺手新建子目录。",
    })
}

/// 3. `anchor_list_doc_targets`
fn handle_list_doc_targets(ctx: &McpHttpContext, args: Value) -> Value {
    let cfg = (ctx.hooks.config_provider)();
    let root_id = args.get("rootId").and_then(|v| v.as_str());
    let parent_dir = args.get("parentDir").and_then(|v| v.as_str());
    let max_depth = args
        .get("maxDepth")
        .and_then(|v| v.as_u64())
        .unwrap_or(3)
        .clamp(1, 6) as usize;
    tool_ok(build_doc_targets_payload(&cfg, root_id, parent_dir, max_depth))
}

/// 清洗并规范化相对目录段，防止路径穿越
fn sanitize_relative_dir(raw: &str) -> Result<String, String> {
    let replaced = raw.trim().replace('\\', "/");
    let trimmed = replaced.trim_matches('/');
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    let mut parts = Vec::new();
    for seg in trimmed.split('/') {
        let s = seg.trim();
        if s.is_empty() || s == "." {
            continue;
        }
        if s == ".." || s.contains('\0') {
            return Err(format!("非法目录路径: {raw}"));
        }
        parts.push(s);
    }
    Ok(parts.join("/"))
}

/// 由标题或显式文件名推导安全 `.md` 文件名（工作区统一收敛为 `.md`，外部根兼容 `.markdown`）
fn build_safe_md_filename(
    explicit_name: Option<&str>,
    title: &str,
    allow_markdown_ext: bool,
) -> Result<String, String> {
    let raw = explicit_name
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| title.trim());
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control() {
                '-'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').trim();
    if trimmed.is_empty() {
        return Err("文档标题或文件名不能为空".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.ends_with(".md") {
        Ok(trimmed.to_string())
    } else if lower.ends_with(".markdown") {
        if allow_markdown_ext {
            Ok(trimmed.to_string())
        } else {
            let stem = &trimmed[..trimmed.len() - ".markdown".len()];
            if stem.trim().is_empty() {
                return Err("文档文件名不能为空".to_string());
            }
            Ok(format!("{stem}.md"))
        }
    } else {
        Ok(format!("{trimmed}.md"))
    }
}

/// 4. `anchor_archive_doc`（会话级目录选择门禁 + 计划/文档归档）
fn handle_archive_doc(ctx: &McpHttpContext, client_name: &str, args: Value) -> Value {
    let title = args
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let content = args
        .get("content")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if title.is_empty() {
        return tool_err("title 不能为空");
    }
    if content.trim().is_empty() {
        return tool_err("content 文档正文不能为空");
    }

    let cfg = (ctx.hooks.config_provider)();
    let confirmed_root_raw = args
        .get("confirmedRootId")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());

    // 会话级门禁：未携带用户已确认的目标根标识时，严禁盲写，直接返回实时目录清单供用户挑选
    let Some(confirmed_root_str) = confirmed_root_raw else {
        let mut payload = build_doc_targets_payload(&cfg, None, None, 3);
        if let Some(map) = payload.as_object_mut() {
            map.insert("status".into(), json!("directory_selection_required"));
            map.insert(
                "instruction".into(),
                json!("当前会话尚未选定锚点沉淀目录，文档尚未写入。请向用户列出以上可选目录（置顶最近常用目录 + 工作区知识库与已挂载外部项目文件夹），让用户选择目标目录（也可在选定目录下顺手新建子目录）。用户选定一次后，请将 confirmedRootId 与 confirmedDir 记住并在本会话后续沉淀中持续沿用；如用户中途要求更换目录，请重新调用 anchor_list_doc_targets 让用户挑选。"),
            );
        }
        return tool_ok(payload);
    };

    let (resolved, canonical_root_id, root_name) =
        match resolve_named_doc_root(&cfg, Some(confirmed_root_str)) {
            Ok(v) => v,
            Err(e) => return tool_err(e),
        };
    if matches!(resolved, ResolvedDocRoot::ExternalFile { .. }) {
        return tool_err("外部单文件根不支持归档新建文档，请选择文件夹目录，或使用 anchor_edit_doc 修改该单文件");
    }

    let base_dir = match sanitize_relative_dir(
        args.get("confirmedDir").and_then(|v| v.as_str()).unwrap_or(""),
    ) {
        Ok(d) => d,
        Err(e) => return tool_err(e),
    };
    let create_subdir = match sanitize_relative_dir(
        args.get("createSubdir").and_then(|v| v.as_str()).unwrap_or(""),
    ) {
        Ok(d) => d,
        Err(e) => return tool_err(e),
    };
    let target_dir = match (base_dir.is_empty(), create_subdir.is_empty()) {
        (true, true) => String::new(),
        (false, true) => base_dir,
        (true, false) => create_subdir,
        (false, false) => format!("{base_dir}/{create_subdir}"),
    };

    let file_name = match build_safe_md_filename(
        args.get("fileName").and_then(|v| v.as_str()),
        &title,
        resolved.is_external(),
    ) {
        Ok(name) => name,
        Err(e) => return tool_err(e),
    };
    let rel_path = if target_dir.is_empty() {
        file_name
    } else {
        format!("{target_dir}/{file_name}")
    };
    let overwrite = args
        .get("overwriteExisting")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    let is_external = resolved.is_external();
    let written = {
        let _guard = ctx.hooks.shard_lock.lock().unwrap();
        if !target_dir.is_empty() {
            if let Err(e) = create_doc_folder_in_root(&resolved, &target_dir, &ctx.hooks.tracker) {
                return tool_err(e);
            }
        }
        // 检查同名文件是否已存在：不静默覆盖，若允许覆盖则先强制留存本地历史快照
        if let Ok(existing) = read_doc_file_in_root(&resolved, &rel_path) {
            if !overwrite {
                return tool_ok(json!({
                    "status": "file_exists",
                    "rootId": canonical_root_id,
                    "rootName": root_name,
                    "relDir": target_dir,
                    "relPath": existing.rel_path,
                    "message": "目标目录已存在同名文档。若要覆盖更新（会自动保留历史快照），请传 overwriteExisting=true；或更换 fileName 另存为新文档。",
                }));
            }
            record_doc_history_snapshot_in_root(
                &ctx.hooks.cache_dir,
                &resolved,
                &existing.rel_path,
                &existing.content,
                true,
            );
        }
        match write_doc_file_in_root(&resolved, &rel_path, &content, &ctx.hooks.tracker) {
            Ok(doc) => doc,
            Err(e) => return tool_err(e),
        }
    };

    // 刷新最近常用沉淀目录排行（仅存本机 config.json）
    let rec_root_id = canonical_root_id.clone();
    let rec_dir = target_dir.clone();
    let rec_ts = now_ms();
    let _ = (ctx.hooks.mutate_config)(Box::new(move |cfg_mut| {
        cfg_mut
            .mcp_recent_dirs
            .retain(|item| !(item.root_id == rec_root_id && item.rel_dir == rec_dir));
        cfg_mut.mcp_recent_dirs.insert(
            0,
            McpRecentDir {
                root_id: rec_root_id,
                rel_dir: rec_dir,
                used_at: rec_ts,
            },
        );
        cfg_mut.mcp_recent_dirs.truncate(MAX_RECENT_DIRS);
    }));

    (ctx.hooks.on_docs_update)(if is_external {
        Some(canonical_root_id.clone())
    } else {
        None
    });

    let display_path = format!("{root_name} / {}", written.rel_path);
    let doc_type_label = match args.get("docType").and_then(|v| v.as_str()) {
        Some("feature-plan") => "实现计划",
        Some("bugfix-plan") => "修复计划",
        Some("design") => "技术方案",
        Some("research") => "调研总结",
        _ => "文档",
    };
    record_audit(
        ctx,
        client_name,
        "anchor_archive_doc",
        "archive",
        format!("沉淀{doc_type_label}：{display_path}"),
        Some("knowledge"),
        Some(canonical_root_id.clone()),
        Some(written.rel_path.clone()),
    );

    tool_ok(json!({
        "status": "archived",
        "rootId": canonical_root_id,
        "rootName": root_name,
        "relDir": target_dir,
        "relPath": written.rel_path,
        "displayPath": display_path,
        "updatedAt": written.updated_at,
        "sessionHint": format!("已沉淀至锚点：〔{display_path}〕。当前会话后续沉淀请自动沿用 confirmedRootId=\"{canonical_root_id}\" 与 confirmedDir=\"{target_dir}\"；如用户要求切换目录，请调用 anchor_list_doc_targets 重新选择。"),
    }))
}

/// 5. `anchor_list_docs`
fn handle_list_docs(ctx: &McpHttpContext, args: Value) -> Value {
    let cfg = (ctx.hooks.config_provider)();
    let (resolved, canonical_root_id, root_name) =
        match resolve_named_doc_root(&cfg, args.get("rootId").and_then(|v| v.as_str())) {
            Ok(v) => v,
            Err(e) => return tool_err(e),
        };
    let dir_filter = match sanitize_relative_dir(args.get("dir").and_then(|v| v.as_str()).unwrap_or(""))
    {
        Ok(d) => d,
        Err(e) => return tool_err(e),
    };
    let include_dirs = args
        .get("includeDirs")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);

    let (entries, truncated) = match list_docs_tree_in_root(&resolved) {
        Ok(v) => v,
        Err(e) => return tool_err(e),
    };
    let prefix = if dir_filter.is_empty() {
        String::new()
    } else {
        format!("{dir_filter}/")
    };
    let filtered: Vec<DocEntry> = entries
        .into_iter()
        .filter(|e| include_dirs || !e.is_dir)
        .filter(|e| {
            if dir_filter.is_empty() {
                true
            } else {
                e.rel_path == dir_filter || e.rel_path.starts_with(&prefix)
            }
        })
        .collect();

    tool_ok(json!({
        "rootId": canonical_root_id,
        "rootName": root_name,
        "truncated": truncated,
        "count": filtered.len(),
        "entries": filtered,
    }))
}

/// 解析文档相对路径（当目标为外部单文件根且省略 relPath 时自动定位到该单文件）
fn resolve_doc_rel_path_arg(
    resolved: &ResolvedDocRoot,
    raw_rel_path: Option<&str>,
) -> Result<String, String> {
    let trimmed = raw_rel_path.map(|s| s.trim()).filter(|s| !s.is_empty());
    match (resolved, trimmed) {
        (ResolvedDocRoot::ExternalFile { file_name, .. }, None) => Ok(file_name.clone()),
        (_, Some(path)) => Ok(path.to_string()),
        (_, None) => Err("缺少 relPath 文档相对路径".to_string()),
    }
}

/// 按标题关键词提取 Markdown 对应章节内容（含其下级子章节）
fn extract_markdown_section(content: &str, heading_query: &str) -> Option<(usize, usize, String)> {
    let target = heading_query.trim().trim_start_matches('#').trim().to_lowercase();
    if target.is_empty() {
        return None;
    }
    let lines: Vec<&str> = content.lines().collect();
    let mut start_idx: Option<(usize, usize)> = None;
    let mut in_fence = false;
    for (idx, line) in lines.iter().enumerate() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        let hashes = trimmed.chars().take_while(|c| *c == '#').count();
        if hashes >= 1 && hashes <= 6 && trimmed[hashes..].starts_with(' ') {
            let title = trimmed[hashes..].trim().to_lowercase();
            if let Some((s_idx, s_level)) = start_idx {
                if hashes <= s_level {
                    let slice = lines[s_idx..idx].join("\n");
                    return Some((s_idx + 1, idx, slice));
                }
            } else if title.contains(&target) {
                start_idx = Some((idx, hashes));
            }
        }
    }
    if let Some((s_idx, _)) = start_idx {
        let slice = lines[s_idx..].join("\n");
        return Some((s_idx + 1, lines.len(), slice));
    }
    None
}

/// 6. `anchor_read_doc`
fn handle_read_doc(ctx: &McpHttpContext, args: Value) -> Value {
    let cfg = (ctx.hooks.config_provider)();
    let (resolved, canonical_root_id, root_name) =
        match resolve_named_doc_root(&cfg, args.get("rootId").and_then(|v| v.as_str())) {
            Ok(v) => v,
            Err(e) => return tool_err(e),
        };
    let rel_path = match resolve_doc_rel_path_arg(
        &resolved,
        args.get("relPath").and_then(|v| v.as_str()),
    ) {
        Ok(p) => p,
        Err(e) => return tool_err(e),
    };
    if rel_path.to_ascii_lowercase().ends_with(".pdf") {
        return tool_err("该文件为 .pdf 便携只读文档，暂不支持文本读取与改写");
    }
    let doc = match read_doc_file_in_root(&resolved, &rel_path) {
        Ok(d) => d,
        Err(e) => return tool_err(e),
    };
    let all_lines: Vec<&str> = doc.content.lines().collect();
    let total_lines = all_lines.len();

    if let Some(heading) = args
        .get("heading")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
    {
        return match extract_markdown_section(&doc.content, heading) {
            Some((s_line, e_line, section_text)) => tool_ok(json!({
                "rootId": canonical_root_id,
                "rootName": root_name,
                "relPath": doc.rel_path,
                "updatedAt": doc.updated_at,
                "totalLines": total_lines,
                "startLine": s_line,
                "endLine": e_line,
                "content": section_text,
            })),
            None => tool_err(format!("未在文档 {} 中找到匹配标题「{heading}」的章节", doc.rel_path)),
        };
    }

    let start_line = args.get("startLine").and_then(|v| v.as_u64()).map(|v| v as usize);
    let end_line = args.get("endLine").and_then(|v| v.as_u64()).map(|v| v as usize);
    if start_line.is_some() || end_line.is_some() {
        let s = start_line.unwrap_or(1).max(1);
        let e = end_line.unwrap_or(total_lines).min(total_lines);
        if s > total_lines || e < s {
            return tool_ok(json!({
                "rootId": canonical_root_id,
                "rootName": root_name,
                "relPath": doc.rel_path,
                "updatedAt": doc.updated_at,
                "totalLines": total_lines,
                "startLine": s,
                "endLine": e,
                "content": "",
            }));
        }
        let sliced = all_lines[(s - 1)..e].join("\n");
        return tool_ok(json!({
            "rootId": canonical_root_id,
            "rootName": root_name,
            "relPath": doc.rel_path,
            "updatedAt": doc.updated_at,
            "totalLines": total_lines,
            "startLine": s,
            "endLine": e,
            "content": sliced,
        }));
    }

    tool_ok(json!({
        "rootId": canonical_root_id,
        "rootName": root_name,
        "relPath": doc.rel_path,
        "updatedAt": doc.updated_at,
        "totalLines": total_lines,
        "content": doc.content,
    }))
}

/// 将片段追加到指定章节末尾（或文末）
fn append_under_heading(existing: &str, heading: Option<&str>, addition: &str) -> Result<String, String> {
    let clean_add = addition.trim_matches('\n');
    let Some(h_query) = heading.map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        if existing.trim().is_empty() {
            return Ok(format!("{clean_add}\n"));
        }
        let sep = if existing.ends_with("\n\n") {
            ""
        } else if existing.ends_with('\n') {
            "\n"
        } else {
            "\n\n"
        };
        return Ok(format!("{existing}{sep}{clean_add}\n"));
    };

    let Some((_, end_line, _)) = extract_markdown_section(existing, h_query) else {
        return Err(format!("未找到匹配标题「{h_query}」的章节，无法定向追加"));
    };
    let mut lines: Vec<String> = existing.lines().map(|l| l.to_string()).collect();
    let insert_pos = end_line.min(lines.len());
    let mut block: Vec<String> = Vec::new();
    if insert_pos > 0 && !lines[insert_pos - 1].trim().is_empty() {
        block.push(String::new());
    }
    for l in clean_add.lines() {
        block.push(l.to_string());
    }
    if insert_pos < lines.len() && !lines[insert_pos].trim().is_empty() {
        block.push(String::new());
    }
    lines.splice(insert_pos..insert_pos, block);
    Ok(lines.join("\n") + "\n")
}

/// 7. `anchor_edit_doc`
fn handle_edit_doc(ctx: &McpHttpContext, client_name: &str, args: Value) -> Value {
    let cfg = (ctx.hooks.config_provider)();
    let (resolved, canonical_root_id, root_name) =
        match resolve_named_doc_root(&cfg, args.get("rootId").and_then(|v| v.as_str())) {
            Ok(v) => v,
            Err(e) => return tool_err(e),
        };
    let rel_path = match resolve_doc_rel_path_arg(
        &resolved,
        args.get("relPath").and_then(|v| v.as_str()),
    ) {
        Ok(p) => p,
        Err(e) => return tool_err(e),
    };
    let mode = args.get("mode").and_then(|v| v.as_str()).unwrap_or("");
    if !matches!(mode, "overwrite" | "append" | "replace") {
        return tool_err("mode 必须为 overwrite、append 或 replace");
    }
    if !is_external_markdown_name(&rel_path) {
        return tool_err("仅支持修改 .md 或 .markdown 格式文档");
    }

    let is_external = resolved.is_external();
    let written = {
        let _guard = ctx.hooks.shard_lock.lock().unwrap();
        let existing = match read_doc_file_in_root(&resolved, &rel_path) {
            Ok(d) => d,
            Err(e) => return tool_err(e),
        };
        let next_content = match mode {
            "overwrite" => {
                let Some(new_body) = args.get("content").and_then(|v| v.as_str()) else {
                    return tool_err("overwrite 模式必须提供 content 参数");
                };
                new_body.to_string()
            }
            "append" => {
                let Some(addition) = args.get("content").and_then(|v| v.as_str()) else {
                    return tool_err("append 模式必须提供 content 参数");
                };
                match append_under_heading(
                    &existing.content,
                    args.get("heading").and_then(|v| v.as_str()),
                    addition,
                ) {
                    Ok(s) => s,
                    Err(e) => return tool_err(e),
                }
            }
            "replace" => {
                let Some(target) = args.get("target").and_then(|v| v.as_str()) else {
                    return tool_err("replace 模式必须提供 target 原文片段");
                };
                if target.is_empty() {
                    return tool_err("replace 模式的 target 不能为空");
                }
                let replacement = args
                    .get("replacement")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let replace_all = args
                    .get("replaceAll")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                if !existing.content.contains(target) {
                    return tool_err("未在文档中找到匹配的 target 原文片段，请先读取确认后再修改");
                }
                if replace_all {
                    existing.content.replace(target, replacement)
                } else {
                    existing.content.replacen(target, replacement, 1)
                }
            }
            _ => unreachable!(),
        };

        // 修改前强制留存单篇本地历史快照，支持随时 Diff 回滚
        record_doc_history_snapshot_in_root(
            &ctx.hooks.cache_dir,
            &resolved,
            &existing.rel_path,
            &existing.content,
            true,
        );
        match write_doc_file_in_root(&resolved, &existing.rel_path, &next_content, &ctx.hooks.tracker)
        {
            Ok(doc) => doc,
            Err(e) => return tool_err(e),
        }
    };

    (ctx.hooks.on_docs_update)(if is_external {
        Some(canonical_root_id.clone())
    } else {
        None
    });

    let display_path = format!("{root_name} / {}", written.rel_path);
    record_audit(
        ctx,
        client_name,
        "anchor_edit_doc",
        mode,
        format!("编辑文档（{mode}）：{display_path}"),
        Some("knowledge"),
        Some(canonical_root_id.clone()),
        Some(written.rel_path.clone()),
    );

    tool_ok(json!({
        "status": "updated",
        "rootId": canonical_root_id,
        "rootName": root_name,
        "relPath": written.rel_path,
        "updatedAt": written.updated_at,
        "historySnapshotSaved": true,
    }))
}

/// 8. `anchor_organize_doc`
fn handle_organize_doc(ctx: &McpHttpContext, client_name: &str, args: Value) -> Value {
    let action = args.get("action").and_then(|v| v.as_str()).unwrap_or("");
    let cfg = (ctx.hooks.config_provider)();
    let (resolved, canonical_root_id, root_name) =
        match resolve_named_doc_root(&cfg, args.get("rootId").and_then(|v| v.as_str())) {
            Ok(v) => v,
            Err(e) => return tool_err(e),
        };
    let is_external = resolved.is_external();

    match action {
        "create_folder" => {
            let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("").trim();
            if path.is_empty() {
                return tool_err("create_folder 必须提供 path 参数");
            }
            let entry = {
                let _guard = ctx.hooks.shard_lock.lock().unwrap();
                match create_doc_folder_in_root(&resolved, path, &ctx.hooks.tracker) {
                    Ok(e) => e,
                    Err(err) => return tool_err(err),
                }
            };
            (ctx.hooks.on_docs_update)(if is_external {
                Some(canonical_root_id.clone())
            } else {
                None
            });
            record_audit(
                ctx,
                client_name,
                "anchor_organize_doc",
                "create_folder",
                format!("新建文件夹：{root_name} / {}", entry.rel_path),
                Some("knowledge"),
                Some(canonical_root_id.clone()),
                Some(entry.rel_path.clone()),
            );
            tool_ok(json!({
                "status": "created",
                "rootId": canonical_root_id,
                "rootName": root_name,
                "entry": entry,
            }))
        }
        "rename_or_move" => {
            let old_path_owned = match resolve_doc_rel_path_arg(
                &resolved,
                args.get("oldPath").and_then(|v| v.as_str()),
            ) {
                Ok(p) => p,
                Err(_) => return tool_err("rename_or_move 必须提供 oldPath 与 newPath 参数"),
            };
            let old_path = old_path_owned.as_str();
            let new_path = args
                .get("newPath")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if old_path.is_empty() || new_path.is_empty() {
                return tool_err("rename_or_move 必须提供 oldPath 与 newPath 参数");
            }
            let move_assets = args
                .get("moveAssets")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let renamed = {
                let _guard = ctx.hooks.shard_lock.lock().unwrap();
                let res = match rename_doc_entry_in_root(
                    &resolved,
                    old_path,
                    new_path,
                    move_assets,
                    &ctx.hooks.tracker,
                ) {
                    Ok(r) => r,
                    Err(e) => return tool_err(e),
                };
                if let ResolvedDocRoot::ExternalFile {
                    ref id,
                    ref parent_dir,
                    ..
                } = resolved
                {
                    let target_id = id.clone();
                    let next_full = parent_dir
                        .join(&res.new_rel_path)
                        .to_string_lossy()
                        .to_string();
                    let _ = (ctx.hooks.mutate_config)(Box::new(move |cfg_mut| {
                        if let Some(entry) = cfg_mut.doc_roots.iter_mut().find(|r| r.id == target_id)
                        {
                            entry.path = next_full;
                        }
                    }));
                }
                let moved_docs: Vec<String> =
                    if matches!(resolved, ResolvedDocRoot::ExternalFile { .. }) {
                        vec![res.new_rel_path.clone()]
                    } else {
                        list_docs_tree_in_root(&resolved)
                            .map(|(entries, _)| entries)
                            .unwrap_or_default()
                            .into_iter()
                            .filter(|e| !e.is_dir && is_external_markdown_name(&e.rel_path))
                            .map(|e| e.rel_path)
                            .collect()
                    };
                migrate_doc_history_on_rename_in_root(
                    &ctx.hooks.cache_dir,
                    &resolved,
                    old_path,
                    &res.new_rel_path,
                    &moved_docs,
                );
                // 同步更新工作区置顶文档列表，防止重命名/移动后残留失效路径
                if !is_external {
                    let old_norm = old_path.trim().replace('\\', "/").trim_matches('/').to_string();
                    let new_norm = res.new_rel_path.clone();
                    let old_prefix = format!("{old_norm}/");
                    let _ = (ctx.hooks.mutate_config)(Box::new(move |cfg_mut| {
                        for pinned in cfg_mut.pinned_docs.iter_mut() {
                            if *pinned == old_norm {
                                *pinned = new_norm.clone();
                            } else if let Some(rest) = pinned.strip_prefix(&old_prefix) {
                                *pinned = format!("{new_norm}/{rest}");
                            }
                        }
                    }));
                }
                res
            };
            if !renamed.rewritten_paths.is_empty() {
                (ctx.hooks.on_docs_links_rewritten)(renamed.rewritten_paths.clone());
            }
            if matches!(resolved, ResolvedDocRoot::ExternalFile { .. }) {
                (ctx.hooks.on_external_watcher_sync)();
            }
            (ctx.hooks.on_docs_update)(if is_external {
                Some(canonical_root_id.clone())
            } else {
                None
            });
            record_audit(
                ctx,
                client_name,
                "anchor_organize_doc",
                "rename_or_move",
                format!("移动/重命名：{root_name} / {old_path} -> {}", renamed.new_rel_path),
                Some("knowledge"),
                Some(canonical_root_id.clone()),
                Some(renamed.new_rel_path.clone()),
            );
            tool_ok(json!({
                "status": "moved",
                "rootId": canonical_root_id,
                "rootName": root_name,
                "oldPath": old_path,
                "newPath": renamed.new_rel_path,
                "assetsMoved": renamed.assets_moved,
                "rewrittenPaths": renamed.rewritten_paths,
            }))
        }
        _ => tool_err("action 必须为 create_folder 或 rename_or_move"),
    }
}

/// 判断任务是否落在指定日期区间 `[start, end]` 内
fn task_overlaps_range(task: &Value, start: &str, end: &str) -> bool {
    let due = task.get("due").and_then(|v| v.as_str()).unwrap_or("");
    let s = task.get("startDate").and_then(|v| v.as_str()).unwrap_or("");
    if due.is_empty() && s.is_empty() {
        return false;
    }
    let t_start = if s.is_empty() { due } else { s };
    let t_end = if due.is_empty() { s } else { due };
    t_start <= end && t_end >= start
}

/// 9. `anchor_list_tasks`
fn handle_list_tasks(ctx: &McpHttpContext, args: Value) -> Value {
    let cfg = (ctx.hooks.config_provider)();
    let data_dir = cfg.active_data_dir();
    let ws = match load_workspace(&data_dir) {
        Ok(w) => w,
        Err(e) => return tool_err(format!("读取工作区失败: {e}")),
    };
    let view = args.get("view").and_then(|v| v.as_str()).unwrap_or("all");
    let start_date = args
        .get("startDate")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());
    let end_date = args
        .get("endDate")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());
    if let Some(sd) = start_date {
        if let Err(e) = validate_date_str(sd) {
            return tool_err(e);
        }
    }
    if let Some(ed) = end_date {
        if let Err(e) = validate_date_str(ed) {
            return tool_err(e);
        }
    }

    let status_filter = args.get("status").and_then(|v| v.as_str());
    let prio_filter = args.get("prio").and_then(|v| v.as_u64());
    let limit = args
        .get("limit")
        .and_then(|v| v.as_u64())
        .unwrap_or(100)
        .clamp(1, 200) as usize;

    let mut project_id_filter = args
        .get("projectId")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if project_id_filter.is_none() {
        if let Some(pname) = args
            .get("projectName")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_lowercase())
            .filter(|s| !s.is_empty())
        {
            if let Some(arr) = ws.projects.as_array() {
                project_id_filter = arr
                    .iter()
                    .filter(|v| is_record_active(v))
                    .find(|p| {
                        p.get("name")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_lowercase()
                            .contains(&pname)
                    })
                    .and_then(|p| p.get("id").and_then(|v| v.as_str()).map(|s| s.to_string()));
                if project_id_filter.is_none() {
                    return tool_ok(json!({ "count": 0, "tasks": [] }));
                }
            }
        }
    }

    let today_naive = Local::now().date_naive();
    let today = today_naive.format("%Y-%m-%d").to_string();
    let weekday_offset = today_naive.weekday().num_days_from_monday() as i64;
    let week_start = (today_naive - ChronoDuration::days(weekday_offset))
        .format("%Y-%m-%d")
        .to_string();
    let week_end = (today_naive + ChronoDuration::days(6 - weekday_offset))
        .format("%Y-%m-%d")
        .to_string();
    let month_start = NaiveDate::from_ymd_opt(today_naive.year(), today_naive.month(), 1)
        .unwrap_or(today_naive)
        .format("%Y-%m-%d")
        .to_string();
    let next_month = if today_naive.month() == 12 {
        NaiveDate::from_ymd_opt(today_naive.year() + 1, 1, 1).unwrap_or(today_naive)
    } else {
        NaiveDate::from_ymd_opt(today_naive.year(), today_naive.month() + 1, 1).unwrap_or(today_naive)
    };
    let month_end = (next_month - ChronoDuration::days(1))
        .format("%Y-%m-%d")
        .to_string();

    let mut matched: Vec<Value> = ws
        .tasks
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter(|v| is_record_active(v))
                .filter(|t| {
                    let done = t.get("done").and_then(|v| v.as_bool()).unwrap_or(false)
                        || t.get("status").and_then(|v| v.as_str()) == Some("done");
                    let due = t.get("due").and_then(|v| v.as_str()).unwrap_or("");
                    let s = t.get("startDate").and_then(|v| v.as_str()).unwrap_or("");

                    if let (Some(sd), Some(ed)) = (start_date, end_date) {
                        if !task_overlaps_range(t, sd, ed) {
                            return false;
                        }
                    } else if let Some(sd) = start_date {
                        if !task_overlaps_range(t, sd, "9999-12-31") {
                            return false;
                        }
                    } else if let Some(ed) = end_date {
                        if !task_overlaps_range(t, "0000-01-01", ed) {
                            return false;
                        }
                    } else {
                        match view {
                            "today" => {
                                if done || !task_overlaps_range(t, &today, &today) {
                                    return false;
                                }
                            }
                            "overdue" => {
                                if done || due.is_empty() || due >= today.as_str() {
                                    return false;
                                }
                            }
                            "week" => {
                                if done || !task_overlaps_range(t, &week_start, &week_end) {
                                    return false;
                                }
                            }
                            "month" => {
                                if done || !task_overlaps_range(t, &month_start, &month_end) {
                                    return false;
                                }
                            }
                            "unscheduled" => {
                                if done || !due.is_empty() || !s.is_empty() {
                                    return false;
                                }
                            }
                            "done" => {
                                if !done {
                                    return false;
                                }
                            }
                            _ => {}
                        }
                    }

                    if let Some(st) = status_filter {
                        let cur = t
                            .get("status")
                            .and_then(|v| v.as_str())
                            .unwrap_or(if done { "done" } else { "todo" });
                        if cur != st {
                            return false;
                        }
                    }
                    if let Some(p) = prio_filter {
                        if t.get("prio").and_then(|v| v.as_u64()).unwrap_or(2) != p {
                            return false;
                        }
                    }
                    if let Some(ref pid) = project_id_filter {
                        if t.get("projectId").and_then(|v| v.as_str()).unwrap_or("") != pid.as_str() {
                            return false;
                        }
                    }
                    true
                })
                .cloned()
                .collect()
        })
        .unwrap_or_default();

    matched.sort_by(|a, b| {
        let pa = a.get("prio").and_then(|v| v.as_u64()).unwrap_or(2);
        let pb = b.get("prio").and_then(|v| v.as_u64()).unwrap_or(2);
        let ua = a.get("updatedAt").and_then(|v| v.as_u64()).unwrap_or(0);
        let ub = b.get("updatedAt").and_then(|v| v.as_u64()).unwrap_or(0);
        pa.cmp(&pb).then_with(|| ub.cmp(&ua))
    });
    matched.truncate(limit);

    tool_ok(json!({
        "today": today,
        "count": matched.len(),
        "tasks": matched,
    }))
}

/// 预校验完成的待写入媒体/附件项（全部校验通过后再统一落盘，避免中途报错遗留孤儿文件）
enum PreparedMedia {
    Link {
        name: String,
        url: String,
    },
    Binary {
        source_path: Option<PathBuf>,
        file_name: String,
        mime_type: String,
        is_bitmap: bool,
        alt: String,
        bytes: Vec<u8>,
    },
}

/// 根据二进制文件头魔数识别受允许的位图格式（PNG/JPEG/GIF/WebP/BMP/AVIF），严格排除 SVG
fn detect_bitmap_magic(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.len() >= 8 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" {
        return Some(("png", "image/png"));
    }
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some(("jpg", "image/jpeg"));
    }
    if bytes.len() >= 6 && (&bytes[0..6] == b"GIF87a" || &bytes[0..6] == b"GIF89a") {
        return Some(("gif", "image/gif"));
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some(("webp", "image/webp"));
    }
    if bytes.len() >= 2 && &bytes[0..2] == b"BM" {
        return Some(("bmp", "image/bmp"));
    }
    if bytes.len() >= 12
        && &bytes[4..8] == b"ftyp"
        && (&bytes[8..12] == b"avif" || &bytes[8..12] == b"avis")
    {
        return Some(("avif", "image/avif"));
    }
    None
}

/// 将受允许的位图 MIME 映射为标准扩展名与规范 MIME
fn bitmap_ext_from_mime(mime: &str) -> Option<(&'static str, &'static str)> {
    match mime.trim().to_ascii_lowercase().as_str() {
        "image/png" => Some(("png", "image/png")),
        "image/jpeg" | "image/jpg" => Some(("jpg", "image/jpeg")),
        "image/gif" => Some(("gif", "image/gif")),
        "image/webp" => Some(("webp", "image/webp")),
        "image/bmp" | "image/x-ms-bmp" => Some(("bmp", "image/bmp")),
        "image/avif" => Some(("avif", "image/avif")),
        _ => None,
    }
}

/// 解析纯 Base64 字符串或 `data:<mime>;base64,...` 编码数据
fn decode_base64_or_data_url(raw: &str) -> Result<(Vec<u8>, Option<String>), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("dataBase64 内容不能为空".to_string());
    }
    let (header_mime, b64_part) = if let Some(rest) = trimmed.strip_prefix("data:") {
        let Some((meta, payload)) = rest.split_once(',') else {
            return Err("无效的 data URL 格式，缺少逗号分隔符".to_string());
        };
        let meta_lower = meta.to_ascii_lowercase();
        if !meta_lower.contains(";base64") {
            return Err("data URL 必须使用 base64 编码".to_string());
        }
        let mime = meta
            .split(';')
            .next()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        (mime, payload)
    } else {
        (None, trimmed)
    };
    let compact: String = b64_part
        .chars()
        .filter(|c| !c.is_ascii_whitespace())
        .collect();
    if compact.is_empty() {
        return Err("Base64 载荷不能为空".to_string());
    }
    let bytes = decode_base64(&compact).map_err(|_| "无效的 Base64 编码数据".to_string())?;
    if bytes.is_empty() {
        return Err("解码后的文件字节为空".to_string());
    }
    Ok((bytes, header_mime))
}

/// 确保文件名具备非空主干与目标扩展名（位图模式下强制修正缺失或非位图扩展名如 .tmp，防外部根读取裂图）
fn ensure_filename_ext(raw_name: &str, target_ext: &str, force_bitmap_ext: bool) -> String {
    let clean_base = raw_name
        .trim()
        .replace('\\', "/")
        .rsplit('/')
        .next()
        .unwrap_or("")
        .trim()
        .to_string();
    let default_stem = if target_ext == "bin" { "file" } else { "image" };
    if clean_base.is_empty() {
        return format!("{default_stem}.{target_ext}");
    }
    if let Some((stem, ext)) = clean_base.rsplit_once('.') {
        if !stem.is_empty() && !ext.is_empty() {
            if !force_bitmap_ext || allowed_bitmap_mime_from_ext(ext).is_some() {
                return clean_base;
            }
            return format!("{stem}.{target_ext}");
        }
    }
    format!("{clean_base}.{target_ext}")
}

/// 判断字节前缀是否疑似 SVG/XML 矢量脚本，防止伪装成位图绕过安全红线
fn looks_like_svg_payload(bytes: &[u8]) -> bool {
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(256)]).to_ascii_lowercase();
    head.contains("<svg")
}

/// 校验并预读取单条媒体/附件规格（支持本机路径 filePath、Base64 数据 dataBase64 与网页链接 url）
fn prepare_media_item(raw: &Value, image_only: bool) -> Result<PreparedMedia, String> {
    let Some(spec) = raw.as_object() else {
        return Err("媒体/附件列表中每一项必须为对象".to_string());
    };
    let file_path_raw = spec
        .get("filePath")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());
    let base64_raw = spec
        .get("dataBase64")
        .or_else(|| spec.get("dataUrl"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());
    let url_raw = spec
        .get("url")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());

    let source_count =
        usize::from(file_path_raw.is_some()) + usize::from(base64_raw.is_some()) + usize::from(url_raw.is_some());
    if source_count == 0 {
        return Err(if image_only {
            "每张图片必须提供 filePath 或 dataBase64 之一".to_string()
        } else {
            "每项附件必须提供 filePath、dataBase64 或 url 之一".to_string()
        });
    }
    if source_count > 1 {
        return Err("单项附件不可同时传入多个来源（filePath / dataBase64 / url 请仅选其一）".to_string());
    }

    let explicit_name = spec
        .get("fileName")
        .or_else(|| spec.get("name"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());
    let explicit_mime = spec
        .get("mimeType")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());
    let explicit_alt = spec
        .get("alt")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());

    if let Some(link_url) = url_raw {
        if image_only {
            return Err("知识库文档插图仅支持本机路径 filePath 或 dataBase64，不支持 url 链接附件".to_string());
        }
        let lower = link_url.to_ascii_lowercase();
        if !(lower.starts_with("http://") || lower.starts_with("https://")) {
            return Err("链接附件 url 必须以 http:// 或 https:// 开头".to_string());
        }
        let display_name = explicit_name.unwrap_or(link_url).to_string();
        return Ok(PreparedMedia::Link {
            name: display_name,
            url: link_url.to_string(),
        });
    }

    let max_bytes = if image_only {
        MAX_MCP_IMAGE_BYTES
    } else {
        MAX_MCP_ATTACHMENT_BYTES
    };

    let (source_path, raw_name_candidate, bytes, header_mime) = if let Some(fp) = file_path_raw {
        let Some(norm_path) = normalize_pasted_local_path(fp) else {
            return Err(format!("filePath 必须为本机绝对路径或 ~/ 路径：{fp}"));
        };
        let canon = fs::canonicalize(&norm_path)
            .map_err(|_| format!("本地文件不存在或无法访问：{}", norm_path.display()))?;
        let meta = fs::metadata(&canon)
            .map_err(|e| format!("无法读取文件元数据：{} ({e})", canon.display()))?;
        if !meta.is_file() {
            return Err(format!("指定路径不是普通文件：{}", canon.display()));
        }
        if meta.len() == 0 {
            return Err(format!("文件内容为空：{}", canon.display()));
        }
        if meta.len() as usize > max_bytes {
            let limit_mb = max_bytes / (1024 * 1024);
            return Err(format!("文件大小超过 {limit_mb} MB 限制：{}", canon.display()));
        }
        let bytes = fs::read(&canon)
            .map_err(|e| format!("读取本地文件失败：{} ({e})", canon.display()))?;
        let orig_name = canon
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_string();
        (Some(canon), explicit_name.unwrap_or(&orig_name).to_string(), bytes, None)
    } else {
        let b64 = base64_raw.unwrap();
        let (bytes, hdr_mime) = decode_base64_or_data_url(b64)?;
        if bytes.len() > max_bytes {
            let limit_mb = max_bytes / (1024 * 1024);
            return Err(format!("解码后的文件大小超过 {limit_mb} MB 限制"));
        }
        (None, explicit_name.unwrap_or("").to_string(), bytes, hdr_mime)
    };

    // 1. 优先通过二进制文件头魔数识别位图格式（兼顾无后缀临时文件与裸 Base64）
    let magic_bitmap = detect_bitmap_magic(&bytes);
    let raw_ext = Path::new(&raw_name_candidate)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let is_svg = raw_ext == "svg"
        || header_mime
            .as_deref()
            .map(|m| m.eq_ignore_ascii_case("image/svg+xml"))
            .unwrap_or(false)
        || explicit_mime
            .map(|m| m.eq_ignore_ascii_case("image/svg+xml"))
            .unwrap_or(false)
        || looks_like_svg_payload(&bytes);

    let bitmap_info = if is_svg {
        None
    } else if let Some(pair) = magic_bitmap {
        Some(pair)
    } else if let Some(pair) = header_mime.as_deref().and_then(bitmap_ext_from_mime) {
        Some(pair)
    } else if let Some(pair) = explicit_mime.and_then(bitmap_ext_from_mime) {
        Some(pair)
    } else if let Some(mime) = allowed_bitmap_mime_from_ext(&raw_ext) {
        let ext_norm = if raw_ext == "jpeg" { "jpg" } else { "png" };
        let canonical_ext = match mime {
            "image/png" => "png",
            "image/jpeg" => "jpg",
            "image/gif" => "gif",
            "image/webp" => "webp",
            "image/bmp" => "bmp",
            "image/avif" => "avif",
            _ => ext_norm,
        };
        Some((canonical_ext, mime))
    } else {
        None
    };

    if image_only && bitmap_info.is_none() {
        return Err(
            "知识库文档插图仅支持 PNG/JPG/GIF/WebP/BMP/AVIF 位图图片，不支持 SVG 或非图片文件"
                .to_string(),
        );
    }

    let (is_bitmap, resolved_ext, resolved_mime) = if let Some((ext, mime)) = bitmap_info {
        (true, ext.to_string(), mime.to_string())
    } else {
        let ext = if !raw_ext.is_empty() {
            raw_ext.clone()
        } else if header_mime
            .as_deref()
            .or(explicit_mime)
            .map(|m| m.eq_ignore_ascii_case("application/pdf"))
            .unwrap_or(false)
        {
            "pdf".to_string()
        } else {
            "bin".to_string()
        };
        let mime = header_mime
            .or_else(|| explicit_mime.map(|s| s.to_string()))
            .filter(|m| !m.eq_ignore_ascii_case("application/octet-stream"))
            .unwrap_or_else(|| infer_mime_type(&ext));
        (false, ext, mime)
    };

    let final_name = ensure_filename_ext(&raw_name_candidate, &resolved_ext, is_bitmap);
    let default_alt = Path::new(&final_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("图片")
        .to_string();
    let alt = explicit_alt.unwrap_or(&default_alt).to_string();

    Ok(PreparedMedia::Binary {
        source_path,
        file_name: final_name,
        mime_type: resolved_mime,
        is_bitmap,
        alt,
        bytes,
    })
}

/// 批量预校验媒体/附件数组（限制 1 ~ 20 项）
fn prepare_media_list(raw_items: &[Value], image_only: bool) -> Result<Vec<PreparedMedia>, String> {
    if raw_items.len() > MAX_MCP_MEDIA_BATCH {
        return Err(format!("单次最多附加 {MAX_MCP_MEDIA_BATCH} 项图片或附件"));
    }
    let mut out = Vec::with_capacity(raw_items.len());
    for item in raw_items {
        out.push(prepare_media_item(item, image_only)?);
    }
    Ok(out)
}

/// 将已预校验的媒体项写入 `<dataDir>/attachments/` 并构造与前端 `Attachment` 同构的 JSON 对象
fn persist_prepared_as_record_attachment(
    data_dir: &Path,
    item: &PreparedMedia,
    now: u64,
) -> Result<Value, String> {
    match item {
        PreparedMedia::Link { name, url } => Ok(json!({
            "id": format!("att-{}", generate_mcp_hex(8)),
            "kind": "link",
            "name": name,
            "url": url,
            "createdAt": now,
        })),
        PreparedMedia::Binary {
            file_name,
            mime_type,
            is_bitmap,
            bytes,
            ..
        } => {
            let meta = save_attachment_bytes(data_dir, file_name, mime_type, bytes)?;
            Ok(json!({
                "id": meta.id,
                "kind": if *is_bitmap { "image" } else { "file" },
                "name": meta.name,
                "relPath": meta.rel_path,
                "mimeType": meta.mime_type,
                "size": meta.size,
                "createdAt": now,
            }))
        }
    }
}

/// 解析附件合并模式（默认 append 安全追加，显式 replace 替换）
fn parse_attachment_mode(raw: Option<&str>) -> Result<&'static str, String> {
    match raw.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        None | Some("append") => Ok("append"),
        Some("replace") => Ok("replace"),
        Some(other) => Err(format!("无效的 attachmentMode：{other}（仅支持 append 或 replace）")),
    }
}

/// 按指定模式将新增附件合并到待办或灵感记录的 `attachments` 字段
fn merge_record_attachments(
    obj: &mut serde_json::Map<String, Value>,
    added: Vec<Value>,
    mode: &str,
) {
    if mode == "replace" {
        obj.insert("attachments".into(), Value::Array(added));
        return;
    }
    let mut cur = obj
        .get("attachments")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    cur.extend(added);
    obj.insert("attachments".into(), Value::Array(cur));
}

/// 计算工作区文档 `<dataDir>/docs/<docRelPath>` 指向 `<dataDir>/<attRelPath>` 的便携相对路径
fn compute_workspace_doc_attachment_rel_path(doc_rel_path: &str, att_rel_path: &str) -> String {
    let norm_doc = doc_rel_path.replace('\\', "/");
    let norm_att = att_rel_path.replace('\\', "/").trim_start_matches('/').to_string();
    let depth = norm_doc
        .split('/')
        .filter(|seg| !seg.trim().is_empty())
        .count()
        .max(1);
    format!("{}{}", "../".repeat(depth), norm_att)
}

/// 构造规范的 Markdown 图片语法片段（路径含空格或括号时自动使用尖括号包裹）
fn format_markdown_image(alt: &str, rel_path: &str) -> String {
    let clean_alt = alt
        .replace(['\r', '\n'], " ")
        .replace(']', "\\]")
        .trim()
        .to_string();
    let needs_angles = rel_path.contains(' ') || rel_path.contains('(') || rel_path.contains(')');
    if needs_angles {
        format!("![{clean_alt}](<{rel_path}>)")
    } else {
        format!("![{clean_alt}]({rel_path})")
    }
}

/// 若外部文档源图片已直接位于本文档同名 `.assets/` 目录内，返回其相对路径避免重复拷贝
fn reuse_if_inside_external_assets(
    source_path: &Path,
    doc_full: &Path,
    assets_folder_name: &str,
) -> Option<String> {
    let doc_dir = doc_full.parent()?;
    let assets_dir = fs::canonicalize(doc_dir.join(assets_folder_name)).ok()?;
    let canon_src = fs::canonicalize(source_path).ok()?;
    let rel = canon_src.strip_prefix(&assets_dir).ok()?;
    let mut comps = rel.components();
    let first = comps.next()?;
    if comps.next().is_some() {
        return None;
    }
    let file_name = first.as_os_str().to_str()?;
    if file_name.is_empty() {
        return None;
    }
    Some(format!("{assets_folder_name}/{file_name}"))
}

/// 10. `anchor_upsert_tasks`
fn handle_upsert_tasks(ctx: &McpHttpContext, client_name: &str, args: Value) -> Value {
    let Some(req_tasks) = args.get("tasks").and_then(|v| v.as_array()) else {
        return tool_err("tasks 必须为非空数组");
    };
    if req_tasks.is_empty() || req_tasks.len() > 50 {
        return tool_err("单次最多批量处理 1 ~ 50 条待办任务");
    }

    // 第一阶段：先完成全部任务附件的预校验与预读取，确保任意一项失败时不向磁盘残留孤儿文件
    let mut prepared_task_attachments: Vec<(Option<Vec<PreparedMedia>>, &'static str)> =
        Vec::with_capacity(req_tasks.len());
    for raw in req_tasks {
        let Some(spec) = raw.as_object() else {
            return tool_err("tasks 数组中每一项必须为对象");
        };
        let mode = match parse_attachment_mode(spec.get("attachmentMode").and_then(|v| v.as_str()))
        {
            Ok(m) => m,
            Err(e) => return tool_err(e),
        };
        let prepared = match spec.get("attachments") {
            None => None,
            Some(v) => {
                let Some(arr) = v.as_array() else {
                    return tool_err("attachments 必须为数组");
                };
                match prepare_media_list(arr, false) {
                    Ok(list) => Some(list),
                    Err(e) => return tool_err(e),
                }
            }
        };
        prepared_task_attachments.push((prepared, mode));
    }

    let cfg = (ctx.hooks.config_provider)();
    let data_dir = cfg.active_data_dir();
    let now = now_ms();
    let mut total_added_attachments: usize = 0;

    let updated_items = {
        let _guard = ctx.hooks.shard_lock.lock().unwrap();
        let mut items = match read_shard_array(&data_dir, "tasks.json") {
            Ok(v) => v,
            Err(e) => return tool_err(e),
        };
        let projects = read_shard_array(&data_dir, "projects.json").unwrap_or_default();

        // 预检全部任务字段合法性与待更新 ID 存在性，确保任意一项失败时不落盘孤儿附件
        for raw in req_tasks {
            let Some(spec) = raw.as_object() else {
                return tool_err("tasks 数组中每一项必须为对象");
            };
            if let Some(st) = spec.get("status").and_then(|v| v.as_str()) {
                if valid_task_status(st).is_none() {
                    return tool_err(format!("无效的看板状态: {st}"));
                }
            }
            if let Some(due_val) = spec.get("due").and_then(|v| v.as_str()) {
                if let Err(e) = validate_date_str(due_val.trim()) {
                    return tool_err(e);
                }
            }
            if let Some(sd_val) = spec.get("startDate").and_then(|v| v.as_str()) {
                if let Err(e) = validate_date_str(sd_val.trim()) {
                    return tool_err(e);
                }
            }
            let existing_id = spec
                .get("id")
                .and_then(|v| v.as_str())
                .map(|s| s.trim())
                .filter(|s| !s.is_empty());
            if let Some(target_id) = existing_id {
                let exists = items.iter().any(|t| {
                    is_record_active(t) && t.get("id").and_then(|v| v.as_str()) == Some(target_id)
                });
                if !exists {
                    return tool_err(format!("未找到活跃待办任务 ID: {target_id}"));
                }
            } else {
                let raw_note = spec.get("note").and_then(|v| v.as_str()).unwrap_or("");
                let explicit_title = spec
                    .get("title")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                let derived = derive_task_title(raw_note);
                if explicit_title.is_empty() && derived.is_empty() && raw_note.trim().is_empty() {
                    return tool_err("新建待办时 note 或 title 不能为空");
                }
                let st_opt = spec
                    .get("startTime")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty());
                let et_opt = spec
                    .get("endTime")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty());
                if let Err(e) = validate_time_range(st_opt, et_opt) {
                    return tool_err(e);
                }
            }
        }

        let resolve_project_id = |pid: Option<&str>, pname: Option<&str>| -> String {
            if let Some(id) = pid.map(|s| s.trim()).filter(|s| !s.is_empty()) {
                return id.to_string();
            }
            if let Some(name) = pname.map(|s| s.trim().to_lowercase()).filter(|s| !s.is_empty()) {
                if let Some(found) = projects
                    .iter()
                    .filter(|v| is_record_active(v))
                    .find(|p| {
                        p.get("name")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_lowercase()
                            == name
                    })
                    .or_else(|| {
                        projects.iter().filter(|v| is_record_active(v)).find(|p| {
                            p.get("name")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_lowercase()
                                .contains(&name)
                        })
                    })
                {
                    if let Some(id) = found.get("id").and_then(|v| v.as_str()) {
                        return id.to_string();
                    }
                }
            }
            String::new()
        };

        let mut changed: Vec<Value> = Vec::with_capacity(req_tasks.len());
        for (idx, raw) in req_tasks.iter().enumerate() {
            let Some(spec) = raw.as_object() else {
                return tool_err("tasks 数组中每一项必须为对象");
            };
            let existing_id = spec
                .get("id")
                .and_then(|v| v.as_str())
                .map(|s| s.trim())
                .filter(|s| !s.is_empty());

            if let Some(target_id) = existing_id {
                let Some(pos) = items.iter().position(|t| {
                    is_record_active(t) && t.get("id").and_then(|v| v.as_str()) == Some(target_id)
                }) else {
                    return tool_err(format!("未找到活跃待办任务 ID: {target_id}"));
                };
                let mut cur = items[pos].clone();
                let Some(obj) = cur.as_object_mut() else {
                    return tool_err("待办记录格式异常");
                };
                if let Some(note_val) = spec.get("note").and_then(|v| v.as_str()) {
                    obj.insert("note".into(), json!(note_val));
                    let derived = derive_task_title(note_val);
                    if spec.get("title").is_none() {
                        obj.insert("title".into(), json!(derived));
                    }
                }
                if let Some(title_val) = spec.get("title").and_then(|v| v.as_str()) {
                    obj.insert("title".into(), json!(title_val.trim()));
                }
                if let Some(prio) = spec.get("prio").and_then(|v| v.as_u64()) {
                    obj.insert("prio".into(), json!(prio.clamp(1, 4)));
                }
                let next_status: Option<&'static str> = if let Some(st) =
                    spec.get("status").and_then(|v| v.as_str())
                {
                    match valid_task_status(st) {
                        Some(v) => Some(v),
                        None => return tool_err(format!("无效的看板状态: {st}")),
                    }
                } else if let Some(done_flag) = spec.get("done").and_then(|v| v.as_bool()) {
                    if done_flag {
                        Some("done")
                    } else {
                        Some("todo")
                    }
                } else {
                    None
                };
                if let Some(st) = next_status {
                    let is_done = st == "done";
                    obj.insert("status".into(), json!(st));
                    obj.insert("done".into(), json!(is_done));
                    if is_done {
                        if obj.get("doneAt").map(|v| v.is_null()).unwrap_or(true) {
                            obj.insert("doneAt".into(), json!(now));
                        }
                    } else {
                        obj.insert("doneAt".into(), Value::Null);
                    }
                }
                if let Some(due_val) = spec.get("due").and_then(|v| v.as_str()) {
                    let due_trim = due_val.trim();
                    if let Err(e) = validate_date_str(due_trim) {
                        return tool_err(e);
                    }
                    obj.insert("due".into(), json!(due_trim));
                }
                if let Some(sd_val) = spec.get("startDate").and_then(|v| v.as_str()) {
                    let sd_trim = sd_val.trim();
                    if let Err(e) = validate_date_str(sd_trim) {
                        return tool_err(e);
                    }
                    if sd_trim.is_empty() {
                        obj.remove("startDate");
                    } else {
                        obj.insert("startDate".into(), json!(sd_trim));
                    }
                }
                // 保持 startDate <= due 合法
                let cur_due = obj
                    .get("due")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let cur_sd = obj
                    .get("startDate")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                if !cur_sd.is_empty() && !cur_due.is_empty() && cur_sd > cur_due {
                    obj.insert("due".into(), json!(cur_sd));
                } else if !cur_sd.is_empty() && cur_due.is_empty() {
                    obj.insert("due".into(), json!(cur_sd));
                    obj.remove("startDate");
                }

                if let Some(st_val) = spec.get("startTime").and_then(|v| v.as_str()) {
                    let t = st_val.trim();
                    if t.is_empty() {
                        obj.remove("startTime");
                    } else {
                        obj.insert("startTime".into(), json!(t));
                    }
                }
                if let Some(et_val) = spec.get("endTime").and_then(|v| v.as_str()) {
                    let t = et_val.trim();
                    if t.is_empty() {
                        obj.remove("endTime");
                    } else {
                        obj.insert("endTime".into(), json!(t));
                    }
                }
                if let Err(e) = validate_time_range(
                    obj.get("startTime").and_then(|v| v.as_str()),
                    obj.get("endTime").and_then(|v| v.as_str()),
                ) {
                    return tool_err(e);
                }

                if spec.contains_key("projectId") || spec.contains_key("projectName") {
                    let pid = resolve_project_id(
                        spec.get("projectId").and_then(|v| v.as_str()),
                        spec.get("projectName").and_then(|v| v.as_str()),
                    );
                    obj.insert("projectId".into(), json!(pid));
                }

                let (ref prepared_opt, att_mode) = prepared_task_attachments[idx];
                if let Some(prepared_list) = prepared_opt {
                    let mut saved_atts = Vec::with_capacity(prepared_list.len());
                    for media in prepared_list {
                        match persist_prepared_as_record_attachment(&data_dir, media, now) {
                            Ok(att) => saved_atts.push(att),
                            Err(e) => return tool_err(e),
                        }
                    }
                    total_added_attachments += saved_atts.len();
                    merge_record_attachments(obj, saved_atts, att_mode);
                }

                obj.insert("updatedAt".into(), json!(now));
                items[pos] = cur.clone();
                changed.push(cur);
            } else {
                let raw_note = spec
                    .get("note")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let explicit_title = spec
                    .get("title")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let title = if !explicit_title.is_empty() {
                    explicit_title
                } else {
                    derive_task_title(&raw_note)
                };
                let final_note = if raw_note.trim().is_empty() {
                    title.clone()
                } else {
                    raw_note
                };
                if title.is_empty() && final_note.trim().is_empty() {
                    return tool_err("新建待办时 note 或 title 不能为空");
                }
                let status = if let Some(st) = spec.get("status").and_then(|v| v.as_str()) {
                    match valid_task_status(st) {
                        Some(v) => v,
                        None => return tool_err(format!("无效的看板状态: {st}")),
                    }
                } else if spec.get("done").and_then(|v| v.as_bool()).unwrap_or(false) {
                    "done"
                } else {
                    "todo"
                };
                let done = status == "done";
                let prio = spec.get("prio").and_then(|v| v.as_u64()).unwrap_or(2).clamp(1, 4);
                let mut due = spec
                    .get("due")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let mut start_date = spec
                    .get("startDate")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if let Err(e) = validate_date_str(&due) {
                    return tool_err(e);
                }
                if let Err(e) = validate_date_str(&start_date) {
                    return tool_err(e);
                }
                if !start_date.is_empty() && !due.is_empty() && start_date > due {
                    due = start_date.clone();
                } else if !start_date.is_empty() && due.is_empty() {
                    due = start_date.clone();
                    start_date.clear();
                }
                let start_time = spec
                    .get("startTime")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
                let end_time = spec
                    .get("endTime")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
                if let Err(e) = validate_time_range(start_time.as_deref(), end_time.as_deref()) {
                    return tool_err(e);
                }
                let pid = resolve_project_id(
                    spec.get("projectId").and_then(|v| v.as_str()),
                    spec.get("projectName").and_then(|v| v.as_str()),
                );

                let mut saved_atts: Vec<Value> = Vec::new();
                if let Some(ref prepared_list) = prepared_task_attachments[idx].0 {
                    for media in prepared_list {
                        match persist_prepared_as_record_attachment(&data_dir, media, now) {
                            Ok(att) => saved_atts.push(att),
                            Err(e) => return tool_err(e),
                        }
                    }
                    total_added_attachments += saved_atts.len();
                }

                let new_id = format!("a-{}", generate_mcp_hex(8));
                let mut obj = serde_json::Map::new();
                obj.insert("id".into(), json!(new_id));
                obj.insert("title".into(), json!(title));
                obj.insert("note".into(), json!(final_note));
                obj.insert("prio".into(), json!(prio));
                obj.insert("status".into(), json!(status));
                obj.insert("due".into(), json!(due));
                if !start_date.is_empty() {
                    obj.insert("startDate".into(), json!(start_date));
                }
                if let Some(st) = start_time {
                    obj.insert("startTime".into(), json!(st));
                }
                if let Some(et) = end_time {
                    obj.insert("endTime".into(), json!(et));
                }
                obj.insert("done".into(), json!(done));
                obj.insert("doneAt".into(), if done { json!(now) } else { Value::Null });
                obj.insert("projectId".into(), json!(pid));
                obj.insert("rolls".into(), json!(0));
                obj.insert("carriedDate".into(), Value::Null);
                obj.insert("attachments".into(), Value::Array(saved_atts));
                obj.insert("createdAt".into(), json!(now));
                obj.insert("updatedAt".into(), json!(now));
                let created = Value::Object(obj);
                items.insert(0, created.clone());
                changed.push(created);
            }
        }

        if let Err(e) = write_shard_array(&data_dir, "tasks.json", &items, &ctx.hooks.tracker) {
            return tool_err(e);
        }
        changed
    };

    (ctx.hooks.on_shard_update)(ShardUpdateEvent {
        shard: "tasks".to_string(),
        items: updated_items.clone(),
    });
    let first_title = updated_items
        .first()
        .and_then(|v| v.get("title"))
        .and_then(|v| v.as_str())
        .unwrap_or("待办");
    let att_suffix = if total_added_attachments > 0 {
        format!("（附 {total_added_attachments} 项附件）")
    } else {
        String::new()
    };
    let summary = if updated_items.len() == 1 {
        format!("写入待办：{first_title}{att_suffix}")
    } else {
        format!(
            "批量写入 {} 条待办（含「{first_title}」等）{att_suffix}",
            updated_items.len()
        )
    };
    record_audit(
        ctx,
        client_name,
        "anchor_upsert_tasks",
        "upsert",
        summary,
        Some("tasks"),
        None,
        None,
    );

    tool_ok(json!({
        "status": "ok",
        "count": updated_items.len(),
        "addedAttachments": total_added_attachments,
        "tasks": updated_items,
    }))
}

/// 11. `anchor_upsert_project`
fn handle_upsert_project(ctx: &McpHttpContext, client_name: &str, args: Value) -> Value {
    let name = args
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if name.is_empty() {
        return tool_err("项目名称 name 不能为空");
    }
    let color = args
        .get("color")
        .and_then(|v| v.as_str())
        .and_then(valid_project_color)
        .unwrap_or("blue");
    let existing_id = args
        .get("id")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());

    let cfg = (ctx.hooks.config_provider)();
    let data_dir = cfg.active_data_dir();
    let now = now_ms();

    let saved = {
        let _guard = ctx.hooks.shard_lock.lock().unwrap();
        let mut items = match read_shard_array(&data_dir, "projects.json") {
            Ok(v) => v,
            Err(e) => return tool_err(e),
        };
        let item = if let Some(pid) = existing_id {
            let Some(pos) = items.iter().position(|p| {
                is_record_active(p) && p.get("id").and_then(|v| v.as_str()) == Some(pid)
            }) else {
                return tool_err(format!("未找到活跃项目 ID: {pid}"));
            };
            let mut cur = items[pos].clone();
            if let Some(obj) = cur.as_object_mut() {
                obj.insert("name".into(), json!(name));
                if args.get("color").is_some() {
                    obj.insert("color".into(), json!(color));
                }
                obj.insert("updatedAt".into(), json!(now));
            }
            items[pos] = cur.clone();
            cur
        } else {
            let created = json!({
                "id": format!("p-{}", generate_mcp_hex(8)),
                "name": name,
                "color": color,
                "createdAt": now,
                "updatedAt": now,
            });
            items.push(created.clone());
            created
        };
        if let Err(e) = write_shard_array(&data_dir, "projects.json", &items, &ctx.hooks.tracker) {
            return tool_err(e);
        }
        item
    };

    (ctx.hooks.on_shard_update)(ShardUpdateEvent {
        shard: "projects".to_string(),
        items: vec![saved.clone()],
    });
    record_audit(
        ctx,
        client_name,
        "anchor_upsert_project",
        "upsert",
        format!("项目分类：{name}"),
        Some("projects"),
        None,
        None,
    );

    tool_ok(json!({
        "status": "ok",
        "project": saved,
    }))
}

/// 12. `anchor_notes`
fn handle_notes(ctx: &McpHttpContext, client_name: &str, args: Value) -> Value {
    let action = args.get("action").and_then(|v| v.as_str()).unwrap_or("");
    let cfg = (ctx.hooks.config_provider)();
    let data_dir = cfg.active_data_dir();
    let now = now_ms();

    match action {
        "list" => {
            let q = args
                .get("query")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_lowercase();
            let tag_filter = args
                .get("tag")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().trim_start_matches('#').to_lowercase())
                .filter(|s| !s.is_empty());
            let limit = args
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(50)
                .clamp(1, 200) as usize;
            let items = match read_shard_array(&data_dir, "notes.json") {
                Ok(v) => v,
                Err(e) => return tool_err(e),
            };
            let matched: Vec<Value> = items
                .into_iter()
                .filter(|v| is_record_active(v))
                .filter(|n| {
                    if !q.is_empty() {
                        let text = n.get("text").and_then(|v| v.as_str()).unwrap_or("");
                        if !text.to_lowercase().contains(&q) {
                            return false;
                        }
                    }
                    if let Some(ref tg) = tag_filter {
                        let has = n
                            .get("tags")
                            .and_then(|v| v.as_array())
                            .map(|arr| {
                                arr.iter()
                                    .any(|x| x.as_str().unwrap_or("").to_lowercase() == *tg)
                            })
                            .unwrap_or(false);
                        if !has {
                            return false;
                        }
                    }
                    true
                })
                .take(limit)
                .collect();
            tool_ok(json!({ "count": matched.len(), "notes": matched }))
        }
        "create" => {
            let text = args
                .get("text")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let prepared_atts = match args.get("attachments") {
                None => Vec::new(),
                Some(v) => {
                    let Some(arr) = v.as_array() else {
                        return tool_err("attachments 必须为数组");
                    };
                    match prepare_media_list(arr, false) {
                        Ok(list) => list,
                        Err(e) => return tool_err(e),
                    }
                }
            };
            if text.is_empty() && prepared_atts.is_empty() {
                return tool_err("灵感正文 text 与 attachments 不能同时为空");
            }
            let raw_tags: Vec<String> = args
                .get("tags")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                        .collect()
                })
                .unwrap_or_default();
            let tags = normalize_note_tags(raw_tags);
            let created = {
                let _guard = ctx.hooks.shard_lock.lock().unwrap();
                let mut items = match read_shard_array(&data_dir, "notes.json") {
                    Ok(v) => v,
                    Err(e) => return tool_err(e),
                };
                let mut saved_atts = Vec::with_capacity(prepared_atts.len());
                for media in &prepared_atts {
                    match persist_prepared_as_record_attachment(&data_dir, media, now) {
                        Ok(att) => saved_atts.push(att),
                        Err(e) => return tool_err(e),
                    }
                }
                let item = json!({
                    "id": format!("n-{}", generate_mcp_hex(8)),
                    "text": text,
                    "tags": tags,
                    "attachments": saved_atts,
                    "createdAt": now,
                    "updatedAt": now,
                });
                items.insert(0, item.clone());
                if let Err(e) = write_shard_array(&data_dir, "notes.json", &items, &ctx.hooks.tracker)
                {
                    return tool_err(e);
                }
                item
            };
            (ctx.hooks.on_shard_update)(ShardUpdateEvent {
                shard: "notes".to_string(),
                items: vec![created.clone()],
            });
            let preview: String = if text.is_empty() {
                format!("图片/附件灵感（{} 项）", prepared_atts.len())
            } else {
                text.chars().take(36).collect()
            };
            record_audit(
                ctx,
                client_name,
                "anchor_notes",
                "create",
                format!("新增灵感：{preview}"),
                Some("notes"),
                None,
                None,
            );
            tool_ok(json!({ "status": "created", "note": created }))
        }
        "update" => {
            let Some(note_id) = args
                .get("id")
                .and_then(|v| v.as_str())
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
            else {
                return tool_err("update 必须提供灵感 id");
            };
            let att_mode = match parse_attachment_mode(
                args.get("attachmentMode").and_then(|v| v.as_str()),
            ) {
                Ok(m) => m,
                Err(e) => return tool_err(e),
            };
            let prepared_atts = match args.get("attachments") {
                None => None,
                Some(v) => {
                    let Some(arr) = v.as_array() else {
                        return tool_err("attachments 必须为数组");
                    };
                    match prepare_media_list(arr, false) {
                        Ok(list) => Some(list),
                        Err(e) => return tool_err(e),
                    }
                }
            };
            let updated = {
                let _guard = ctx.hooks.shard_lock.lock().unwrap();
                let mut items = match read_shard_array(&data_dir, "notes.json") {
                    Ok(v) => v,
                    Err(e) => return tool_err(e),
                };
                let Some(pos) = items.iter().position(|n| {
                    is_record_active(n) && n.get("id").and_then(|v| v.as_str()) == Some(note_id)
                }) else {
                    return tool_err(format!("未找到活跃灵感 ID: {note_id}"));
                };
                let mut cur = items[pos].clone();
                if let Some(obj) = cur.as_object_mut() {
                    if let Some(t) = args.get("text").and_then(|v| v.as_str()) {
                        obj.insert("text".into(), json!(t));
                    }
                    if let Some(arr) = args.get("tags").and_then(|v| v.as_array()) {
                        let tags = normalize_note_tags(
                            arr.iter()
                                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                                .collect(),
                        );
                        obj.insert("tags".into(), json!(tags));
                    }
                    if let Some(ref media_list) = prepared_atts {
                        let mut saved_atts = Vec::with_capacity(media_list.len());
                        for media in media_list {
                            match persist_prepared_as_record_attachment(&data_dir, media, now) {
                                Ok(att) => saved_atts.push(att),
                                Err(e) => return tool_err(e),
                            }
                        }
                        merge_record_attachments(obj, saved_atts, att_mode);
                    }
                    obj.insert("updatedAt".into(), json!(now));
                }
                items[pos] = cur.clone();
                if let Err(e) = write_shard_array(&data_dir, "notes.json", &items, &ctx.hooks.tracker)
                {
                    return tool_err(e);
                }
                cur
            };
            (ctx.hooks.on_shard_update)(ShardUpdateEvent {
                shard: "notes".to_string(),
                items: vec![updated.clone()],
            });
            record_audit(
                ctx,
                client_name,
                "anchor_notes",
                "update",
                format!("更新灵感：{note_id}"),
                Some("notes"),
                None,
                None,
            );
            tool_ok(json!({ "status": "updated", "note": updated }))
        }
        "convert_to_task" => {
            let Some(note_id) = args
                .get("id")
                .and_then(|v| v.as_str())
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
            else {
                return tool_err("convert_to_task 必须提供灵感 id");
            };
            let due = args
                .get("due")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(today_str);
            if let Err(e) = validate_date_str(&due) {
                return tool_err(e);
            }
            let prio = args.get("prio").and_then(|v| v.as_u64()).unwrap_or(2).clamp(1, 4);
            let project_id = args
                .get("projectId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();

            let created_task = {
                let _guard = ctx.hooks.shard_lock.lock().unwrap();
                let notes = match read_shard_array(&data_dir, "notes.json") {
                    Ok(v) => v,
                    Err(e) => return tool_err(e),
                };
                let Some(note) = notes.iter().find(|n| {
                    is_record_active(n) && n.get("id").and_then(|v| v.as_str()) == Some(note_id)
                }) else {
                    return tool_err(format!("未找到活跃灵感 ID: {note_id}"));
                };
                let text = note
                    .get("text")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let title = derive_task_title(&text);
                let attachments = note
                    .get("attachments")
                    .cloned()
                    .unwrap_or_else(|| json!([]));
                let task = json!({
                    "id": format!("a-{}", generate_mcp_hex(8)),
                    "title": title,
                    "note": text,
                    "prio": prio,
                    "status": "todo",
                    "due": due,
                    "done": false,
                    "doneAt": Value::Null,
                    "projectId": project_id,
                    "rolls": 0,
                    "carriedDate": Value::Null,
                    "attachments": attachments,
                    "createdAt": now,
                    "updatedAt": now,
                });
                let mut tasks = match read_shard_array(&data_dir, "tasks.json") {
                    Ok(v) => v,
                    Err(e) => return tool_err(e),
                };
                tasks.insert(0, task.clone());
                if let Err(e) = write_shard_array(&data_dir, "tasks.json", &tasks, &ctx.hooks.tracker)
                {
                    return tool_err(e);
                }
                task
            };
            (ctx.hooks.on_shard_update)(ShardUpdateEvent {
                shard: "tasks".to_string(),
                items: vec![created_task.clone()],
            });
            record_audit(
                ctx,
                client_name,
                "anchor_notes",
                "convert_to_task",
                format!(
                    "灵感转待办：{}",
                    created_task
                        .get("title")
                        .and_then(|v| v.as_str())
                        .unwrap_or("待办")
                ),
                Some("tasks"),
                None,
                None,
            );
            tool_ok(json!({ "status": "converted", "task": created_task }))
        }
        _ => tool_err("action 必须为 list、create、update 或 convert_to_task"),
    }
}

/// 13. `anchor_stickies`
fn handle_stickies(ctx: &McpHttpContext, client_name: &str, args: Value) -> Value {
    let action = args.get("action").and_then(|v| v.as_str()).unwrap_or("");
    let cfg = (ctx.hooks.config_provider)();
    let data_dir = cfg.active_data_dir();
    let now = now_ms();

    match action {
        "list" => {
            let items = match read_shard_array(&data_dir, "stickies.json") {
                Ok(v) => v,
                Err(e) => return tool_err(e),
            };
            let active: Vec<Value> = items.into_iter().filter(|v| is_record_active(v)).collect();
            tool_ok(json!({ "count": active.len(), "stickies": active }))
        }
        "create" => {
            let content = args
                .get("content")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if content.is_empty() {
                return tool_err("便签内容 content 不能为空");
            }
            let color = normalize_sticky_color(args.get("color").and_then(|v| v.as_str()));
            let pinned = args.get("pinned").and_then(|v| v.as_bool()).unwrap_or(true);
            let auto_open = args
                .get("autoOpen")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let open_on_desktop = args.get("openOnDesktop").and_then(|v| v.as_bool());
            let incoming = json!({
                "id": generate_sticky_id(),
                "title": "",
                "content": content,
                "color": color,
                "pinned": pinned,
                "autoOpen": auto_open,
                "createdAt": now,
                "updatedAt": now,
            });
            let stored = {
                let _guard = ctx.hooks.shard_lock.lock().unwrap();
                match upsert_sticky_in_file(&data_dir, incoming, &ctx.hooks.tracker) {
                    Ok(v) => v,
                    Err(e) => return tool_err(e),
                }
            };
            (ctx.hooks.on_sticky_changed)(stored.clone(), open_on_desktop);
            let preview: String = content.chars().take(36).collect();
            record_audit(
                ctx,
                client_name,
                "anchor_stickies",
                "create",
                format!("新增桌面便签：{preview}"),
                Some("stickies"),
                None,
                None,
            );
            tool_ok(json!({ "status": "created", "sticky": stored }))
        }
        "update" => {
            let Some(sticky_id) = args
                .get("id")
                .and_then(|v| v.as_str())
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
            else {
                return tool_err("update 必须提供便签 id");
            };
            let open_on_desktop = args.get("openOnDesktop").and_then(|v| v.as_bool());
            let stored = {
                let _guard = ctx.hooks.shard_lock.lock().unwrap();
                let items = match read_shard_array(&data_dir, "stickies.json") {
                    Ok(v) => v,
                    Err(e) => return tool_err(e),
                };
                let Some(mut existing) = items
                    .into_iter()
                    .find(|s| is_record_active(s) && s.get("id").and_then(|v| v.as_str()) == Some(sticky_id))
                else {
                    return tool_err(format!("未找到活跃便签 ID: {sticky_id}"));
                };
                if let Some(obj) = existing.as_object_mut() {
                    if let Some(c) = args.get("content").and_then(|v| v.as_str()) {
                        obj.insert("content".into(), json!(c));
                    }
                    if let Some(col) = args.get("color").and_then(|v| v.as_str()) {
                        obj.insert("color".into(), json!(normalize_sticky_color(Some(col))));
                    }
                    if let Some(p) = args.get("pinned").and_then(|v| v.as_bool()) {
                        obj.insert("pinned".into(), json!(p));
                    }
                    if let Some(ao) = args.get("autoOpen").and_then(|v| v.as_bool()) {
                        obj.insert("autoOpen".into(), json!(ao));
                    }
                    obj.insert("updatedAt".into(), json!(now));
                }
                match upsert_sticky_in_file(&data_dir, existing, &ctx.hooks.tracker) {
                    Ok(v) => v,
                    Err(e) => return tool_err(e),
                }
            };
            (ctx.hooks.on_sticky_changed)(stored.clone(), open_on_desktop);
            record_audit(
                ctx,
                client_name,
                "anchor_stickies",
                "update",
                format!("更新桌面便签：{sticky_id}"),
                Some("stickies"),
                None,
                None,
            );
            tool_ok(json!({ "status": "updated", "sticky": stored }))
        }
        "close_window" => {
            let Some(sticky_id) = args
                .get("id")
                .and_then(|v| v.as_str())
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
            else {
                return tool_err("close_window 必须提供便签 id");
            };
            (ctx.hooks.on_sticky_changed)(json!({ "id": sticky_id }), Some(false));
            tool_ok(json!({ "status": "closed", "id": sticky_id }))
        }
        _ => tool_err("action 必须为 list、create、update 或 close_window"),
    }
}

/// 将 YYYY-MM-DD 转为本机时区毫秒时间戳边界
fn local_date_range_ms(start: NaiveDate, end: NaiveDate) -> (u64, u64) {
    let s_dt = start
        .and_hms_opt(0, 0, 0)
        .and_then(|dt| Local.from_local_datetime(&dt).earliest())
        .map(|dt| dt.timestamp_millis().max(0) as u64)
        .unwrap_or(0);
    let e_dt = (end + ChronoDuration::days(1))
        .and_hms_opt(0, 0, 0)
        .and_then(|dt| Local.from_local_datetime(&dt).earliest())
        .map(|dt| dt.timestamp_millis().max(0) as u64)
        .unwrap_or(u64::MAX);
    (s_dt, e_dt)
}

/// 14. `anchor_review_summary`
fn handle_review_summary(ctx: &McpHttpContext, args: Value) -> Value {
    let range = args.get("range").and_then(|v| v.as_str()).unwrap_or("week");
    let anchor_date = match args
        .get("date")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
    {
        Some(raw) => match NaiveDate::parse_from_str(raw, "%Y-%m-%d") {
            Ok(d) => d,
            Err(_) => return tool_err(format!("无效的 date 参数: {raw}")),
        },
        None => Local::now().date_naive(),
    };

    let (start_date, end_date) = match range {
        "day" => (anchor_date, anchor_date),
        "week" => {
            let offset = anchor_date.weekday().num_days_from_monday() as i64;
            let mon = anchor_date - ChronoDuration::days(offset);
            (mon, mon + ChronoDuration::days(6))
        }
        "month" => {
            let first = NaiveDate::from_ymd_opt(anchor_date.year(), anchor_date.month(), 1)
                .unwrap_or(anchor_date);
            let next_first = if anchor_date.month() == 12 {
                NaiveDate::from_ymd_opt(anchor_date.year() + 1, 1, 1).unwrap_or(anchor_date)
            } else {
                NaiveDate::from_ymd_opt(anchor_date.year(), anchor_date.month() + 1, 1)
                    .unwrap_or(anchor_date)
            };
            (first, next_first - ChronoDuration::days(1))
        }
        "year" => {
            let first = NaiveDate::from_ymd_opt(anchor_date.year(), 1, 1).unwrap_or(anchor_date);
            let last = NaiveDate::from_ymd_opt(anchor_date.year(), 12, 31).unwrap_or(anchor_date);
            (first, last)
        }
        "custom" => {
            let Some(sd_raw) = args.get("startDate").and_then(|v| v.as_str()) else {
                return tool_err("range=custom 时必须提供 startDate 与 endDate");
            };
            let Some(ed_raw) = args.get("endDate").and_then(|v| v.as_str()) else {
                return tool_err("range=custom 时必须提供 startDate 与 endDate");
            };
            let Ok(sd) = NaiveDate::parse_from_str(sd_raw.trim(), "%Y-%m-%d") else {
                return tool_err(format!("无效的 startDate: {sd_raw}"));
            };
            let Ok(ed) = NaiveDate::parse_from_str(ed_raw.trim(), "%Y-%m-%d") else {
                return tool_err(format!("无效的 endDate: {ed_raw}"));
            };
            if sd > ed {
                return tool_err("startDate 不能晚于 endDate");
            }
            (sd, ed)
        }
        _ => return tool_err("range 必须为 day、week、month、year 或 custom"),
    };

    let start_str = start_date.format("%Y-%m-%d").to_string();
    let end_str = end_date.format("%Y-%m-%d").to_string();
    let (start_ms, end_ms) = local_date_range_ms(start_date, end_date);
    let today = today_str();

    let cfg = (ctx.hooks.config_provider)();
    let data_dir = cfg.active_data_dir();
    let ws = match load_workspace(&data_dir) {
        Ok(w) => w,
        Err(e) => return tool_err(format!("读取工作区失败: {e}")),
    };

    let mut project_names: HashMap<String, String> = HashMap::new();
    if let Some(arr) = ws.projects.as_array() {
        for p in arr.iter().filter(|v| is_record_active(v)) {
            if let (Some(id), Some(name)) = (
                p.get("id").and_then(|v| v.as_str()),
                p.get("name").and_then(|v| v.as_str()),
            ) {
                project_names.insert(id.to_string(), name.to_string());
            }
        }
    }

    let mut completed_tasks: Vec<Value> = Vec::new();
    let mut created_tasks: Vec<Value> = Vec::new();
    let mut pending_overdue: Vec<Value> = Vec::new();
    let mut prio_counts = [0usize; 4];
    let mut project_counts: HashMap<String, usize> = HashMap::new();

    if let Some(arr) = ws.tasks.as_array() {
        for t in arr.iter().filter(|v| is_record_active(v)) {
            let done = t.get("done").and_then(|v| v.as_bool()).unwrap_or(false)
                || t.get("status").and_then(|v| v.as_str()) == Some("done");
            let done_at = t.get("doneAt").and_then(|v| v.as_u64()).unwrap_or(0);
            let created_at = t.get("createdAt").and_then(|v| v.as_u64()).unwrap_or(0);
            let due = t.get("due").and_then(|v| v.as_str()).unwrap_or("");
            let rolls = t.get("rolls").and_then(|v| v.as_u64()).unwrap_or(0);
            let prio = t.get("prio").and_then(|v| v.as_u64()).unwrap_or(2).clamp(1, 4) as usize;
            let pid = t.get("projectId").and_then(|v| v.as_str()).unwrap_or("");
            let pname = project_names
                .get(pid)
                .cloned()
                .unwrap_or_else(|| "未归类".to_string());

            let brief = json!({
                "id": t.get("id").and_then(|v| v.as_str()).unwrap_or(""),
                "title": t.get("title").and_then(|v| v.as_str()).unwrap_or(""),
                "prio": prio,
                "status": t.get("status").and_then(|v| v.as_str()).unwrap_or("todo"),
                "due": due,
                "rolls": rolls,
                "project": pname,
            });

            if done && done_at >= start_ms && done_at < end_ms {
                prio_counts[prio - 1] += 1;
                *project_counts.entry(pname.clone()).or_insert(0) += 1;
                completed_tasks.push(brief.clone());
            }
            if created_at >= start_ms && created_at < end_ms {
                created_tasks.push(brief.clone());
            }
            if !done && ((!due.is_empty() && due < today.as_str()) || rolls > 0) {
                pending_overdue.push(brief);
            }
        }
    }

    let notes_in_range: Vec<Value> = ws
        .notes
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter(|v| is_record_active(v))
                .filter(|n| {
                    let c = n.get("createdAt").and_then(|v| v.as_u64()).unwrap_or(0);
                    c >= start_ms && c < end_ms
                })
                .map(|n| {
                    json!({
                        "id": n.get("id").and_then(|v| v.as_str()).unwrap_or(""),
                        "text": n.get("text").and_then(|v| v.as_str()).unwrap_or(""),
                        "tags": n.get("tags").cloned().unwrap_or_else(|| json!([])),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let mut docs_in_range: Vec<Value> = Vec::new();
    if let Ok(ws_root) = resolve_doc_root(&cfg, None) {
        if let Ok((entries, _)) = list_docs_tree_in_root(&ws_root) {
            for e in entries {
                if !e.is_dir && e.updated_at >= start_ms && e.updated_at < end_ms {
                    docs_in_range.push(json!({
                        "relPath": e.rel_path,
                        "name": e.name,
                        "updatedAt": e.updated_at,
                    }));
                }
            }
        }
    }

    let denom = completed_tasks.len() + pending_overdue.len();
    let completion_rate = if denom == 0 {
        if completed_tasks.is_empty() {
            0.0
        } else {
            100.0
        }
    } else {
        ((completed_tasks.len() as f64) * 1000.0 / (denom as f64)).round() / 10.0
    };

    tool_ok(json!({
        "range": range,
        "startDate": start_str,
        "endDate": end_str,
        "stats": {
            "completedCount": completed_tasks.len(),
            "createdCount": created_tasks.len(),
            "overdueOrRolledCount": pending_overdue.len(),
            "notesCount": notes_in_range.len(),
            "docsUpdatedCount": docs_in_range.len(),
            "completionRatePercent": completion_rate,
            "completedByPrio": {
                "P1": prio_counts[0],
                "P2": prio_counts[1],
                "P3": prio_counts[2],
                "P4": prio_counts[3],
            },
            "completedByProject": project_counts,
        },
        "completedTasks": completed_tasks,
        "createdTasks": created_tasks,
        "overdueOrRolledTasks": pending_overdue,
        "notes": notes_in_range,
        "docsUpdated": docs_in_range,
    }))
}

/// 15. `anchor_add_media`（统一处理知识库文档插图与已有待办/灵感追加图片、文件或链接附件）
fn handle_add_media(ctx: &McpHttpContext, client_name: &str, args: Value) -> Value {
    let target = args
        .get("target")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    if !matches!(target, "doc" | "task" | "note") {
        return tool_err("target 必须为 doc、task 或 note");
    }

    // 兼容批量 items 数组与顶层单项快捷参数
    let raw_items: Vec<Value> = if let Some(arr) = args.get("items").and_then(|v| v.as_array()) {
        if arr.is_empty() {
            return tool_err("items 不能为空数组");
        }
        arr.clone()
    } else if args.get("filePath").is_some()
        || args.get("dataBase64").is_some()
        || args.get("dataUrl").is_some()
        || args.get("url").is_some()
    {
        vec![args.clone()]
    } else {
        return tool_err("必须提供 items 数组或顶层 filePath / dataBase64 / url 参数");
    };

    let image_only = target == "doc";
    let prepared = match prepare_media_list(&raw_items, image_only) {
        Ok(list) => list,
        Err(e) => return tool_err(e),
    };

    let cfg = (ctx.hooks.config_provider)();
    let data_dir = cfg.active_data_dir();
    let now = now_ms();

    if target == "doc" {
        let insert_mode = args
            .get("insertMode")
            .and_then(|v| v.as_str())
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or("append");
        if !matches!(insert_mode, "append" | "none") {
            return tool_err("insertMode 必须为 append 或 none");
        }
        let heading = args.get("heading").and_then(|v| v.as_str());

        let (resolved, canonical_root_id, root_name) =
            match resolve_named_doc_root(&cfg, args.get("rootId").and_then(|v| v.as_str())) {
                Ok(v) => v,
                Err(e) => return tool_err(e),
            };
        let rel_path = match resolve_doc_rel_path_arg(
            &resolved,
            args.get("relPath").and_then(|v| v.as_str()),
        ) {
            Ok(p) => p,
            Err(e) => return tool_err(e),
        };
        if !is_external_markdown_name(&rel_path) {
            return tool_err("仅支持向 .md 或 .markdown 文档插入图片");
        }

        let is_external = resolved.is_external();
        let (final_rel_path, saved_images, updated_at, snapshot_saved) = {
            let _guard = ctx.hooks.shard_lock.lock().unwrap();
            let existing = match read_doc_file_in_root(&resolved, &rel_path) {
                Ok(d) => d,
                Err(e) => return tool_err(e),
            };
            // 若需自动定位章节插入，先验证章节存在性，避免图片已落盘而正文写入失败
            if insert_mode == "append" {
                if let Err(e) = append_under_heading(&existing.content, heading, "") {
                    return tool_err(e);
                }
            }

            let doc_full_opt = if is_external {
                match resolve_doc_path_in_root(&resolved, &existing.rel_path) {
                    Ok((_, full)) => Some(full),
                    Err(e) => return tool_err(e),
                }
            } else {
                None
            };
            let ext_assets_folder = doc_full_opt
                .as_ref()
                .and_then(|p| p.file_name())
                .and_then(|n| n.to_str())
                .map(|n| format!("{}.assets", doc_stem_for_assets(n)));

            let mut results: Vec<Value> = Vec::with_capacity(prepared.len());
            let mut md_lines: Vec<String> = Vec::with_capacity(prepared.len());

            for media in &prepared {
                let PreparedMedia::Binary {
                    source_path,
                    file_name,
                    mime_type,
                    alt,
                    bytes,
                    ..
                } = media
                else {
                    return tool_err("文档插图不支持非位图类型");
                };

                let (md_rel_path, stored_rel_path) = if is_external {
                    let reused = source_path
                        .as_deref()
                        .zip(doc_full_opt.as_deref())
                        .zip(ext_assets_folder.as_deref())
                        .and_then(|((sp, df), folder)| {
                            reuse_if_inside_external_assets(sp, df, folder)
                        });
                    let rel = match reused {
                        Some(r) => r,
                        None => match save_external_doc_asset_bytes(
                            &resolved,
                            &existing.rel_path,
                            file_name,
                            bytes,
                            &ctx.hooks.tracker,
                        ) {
                            Ok(r) => r,
                            Err(e) => return tool_err(e),
                        },
                    };
                    (rel.clone(), rel)
                } else {
                    let meta = match save_attachment_bytes(&data_dir, file_name, mime_type, bytes) {
                        Ok(m) => m,
                        Err(e) => return tool_err(e),
                    };
                    let portable_rel =
                        compute_workspace_doc_attachment_rel_path(&existing.rel_path, &meta.rel_path);
                    (portable_rel, meta.rel_path)
                };

                let markdown_snippet = format_markdown_image(alt, &md_rel_path);
                md_lines.push(markdown_snippet.clone());
                results.push(json!({
                    "fileName": file_name,
                    "alt": alt,
                    "relPath": md_rel_path,
                    "storedPath": stored_rel_path,
                    "markdown": markdown_snippet,
                    "mimeType": mime_type,
                    "size": bytes.len(),
                }));
            }

            if insert_mode == "append" {
                let md_block = md_lines.join("\n\n");
                let next_content =
                    match append_under_heading(&existing.content, heading, &md_block) {
                        Ok(s) => s,
                        Err(e) => return tool_err(e),
                    };
                record_doc_history_snapshot_in_root(
                    &ctx.hooks.cache_dir,
                    &resolved,
                    &existing.rel_path,
                    &existing.content,
                    true,
                );
                let written = match write_doc_file_in_root(
                    &resolved,
                    &existing.rel_path,
                    &next_content,
                    &ctx.hooks.tracker,
                ) {
                    Ok(doc) => doc,
                    Err(e) => return tool_err(e),
                };
                (written.rel_path, results, Some(written.updated_at), true)
            } else {
                (existing.rel_path, results, None, false)
            }
        };

        if insert_mode == "append" {
            (ctx.hooks.on_docs_update)(if is_external {
                Some(canonical_root_id.clone())
            } else {
                None
            });
        }

        let display_path = format!("{root_name} / {final_rel_path}");
        let action_label = if insert_mode == "append" {
            "插入图片"
        } else {
            "入库图片"
        };
        record_audit(
            ctx,
            client_name,
            "anchor_add_media",
            insert_mode,
            format!("文档{action_label}（{} 张）：{display_path}", saved_images.len()),
            Some("knowledge"),
            Some(canonical_root_id.clone()),
            Some(final_rel_path.clone()),
        );

        return tool_ok(json!({
            "status": "ok",
            "target": "doc",
            "rootId": canonical_root_id,
            "rootName": root_name,
            "relPath": final_rel_path,
            "insertMode": insert_mode,
            "insertedCount": saved_images.len(),
            "historySnapshotSaved": snapshot_saved,
            "updatedAt": updated_at,
            "images": saved_images,
        }));
    }

    // target == "task" | "note"：向已有待办或灵感安全追加图片/文件/链接附件
    let Some(record_id) = args
        .get("id")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
    else {
        return tool_err(format!("target={target} 时必须提供目标记录 id"));
    };

    let (shard_file, shard_name, view_name, label_zh) = if target == "task" {
        ("tasks.json", "tasks", "tasks", "待办")
    } else {
        ("notes.json", "notes", "notes", "灵感")
    };

    let (updated_record, added_attachments) = {
        let _guard = ctx.hooks.shard_lock.lock().unwrap();
        let mut records = match read_shard_array(&data_dir, shard_file) {
            Ok(v) => v,
            Err(e) => return tool_err(e),
        };
        let Some(pos) = records.iter().position(|item| {
            is_record_active(item) && item.get("id").and_then(|v| v.as_str()) == Some(record_id)
        }) else {
            return tool_err(format!("未找到活跃{label_zh} ID: {record_id}"));
        };
        let mut cur = records[pos].clone();
        let Some(obj) = cur.as_object_mut() else {
            return tool_err(format!("{label_zh}记录格式异常"));
        };
        let mut saved_atts = Vec::with_capacity(prepared.len());
        for media in &prepared {
            match persist_prepared_as_record_attachment(&data_dir, media, now) {
                Ok(att) => saved_atts.push(att),
                Err(e) => return tool_err(e),
            }
        }
        merge_record_attachments(obj, saved_atts.clone(), "append");
        obj.insert("updatedAt".into(), json!(now));
        records[pos] = cur.clone();
        if let Err(e) = write_shard_array(&data_dir, shard_file, &records, &ctx.hooks.tracker) {
            return tool_err(e);
        }
        (cur, saved_atts)
    };

    (ctx.hooks.on_shard_update)(ShardUpdateEvent {
        shard: shard_name.to_string(),
        items: vec![updated_record.clone()],
    });
    let summary_title = updated_record
        .get("title")
        .or_else(|| updated_record.get("text"))
        .and_then(|v| v.as_str())
        .map(|s| s.chars().take(32).collect::<String>())
        .unwrap_or_else(|| record_id.to_string());
    record_audit(
        ctx,
        client_name,
        "anchor_add_media",
        target,
        format!("为{label_zh}追加 {} 项附件：{summary_title}", added_attachments.len()),
        Some(view_name),
        None,
        None,
    );

    let mut payload = json!({
        "status": "ok",
        "target": target,
        "id": record_id,
        "addedCount": added_attachments.len(),
        "attachments": added_attachments,
    });
    if let Some(map) = payload.as_object_mut() {
        map.insert(target.to_string(), updated_record);
    }
    tool_ok(payload)
}

/// 待删除规范化目标（用于第一阶段预检、指纹签名与第二阶段精确执行）
enum ResolvedDeleteTarget {
    Doc {
        root: ResolvedDocRoot,
        canonical_root_id: String,
        root_name: String,
        rel_path: String,
        is_single_file_root: bool,
    },
    Task {
        id: String,
        title: String,
    },
    Project {
        id: String,
        name: String,
        delete_tasks: bool,
    },
    Note {
        id: String,
        preview: String,
    },
    Sticky {
        id: String,
        preview: String,
    },
}

/// 15. `anchor_delete_items`（两阶段防同轮连发确认 + 免确认一键授权开关 + 回收站/软删除兜底）
fn handle_delete_items(ctx: &McpHttpContext, client_name: &str, args: Value) -> Value {
    let Some(raw_items) = args.get("items").and_then(|v| v.as_array()) else {
        return tool_err("items 必须为非空待删除数组");
    };
    if raw_items.is_empty() || raw_items.len() > 50 {
        return tool_err("单次删除条数限制在 1 ~ 50 条");
    }

    let cfg = (ctx.hooks.config_provider)();
    let data_dir = cfg.active_data_dir();
    let ws = match load_workspace(&data_dir) {
        Ok(w) => w,
        Err(e) => return tool_err(format!("读取工作区失败: {e}")),
    };

    let mut targets: Vec<ResolvedDeleteTarget> = Vec::with_capacity(raw_items.len());
    let mut summary_lines: Vec<String> = Vec::with_capacity(raw_items.len());
    let mut fp_keys: Vec<String> = Vec::with_capacity(raw_items.len());
    let mut seen_fp: BTreeSet<String> = BTreeSet::new();

    for raw in raw_items {
        let Some(obj) = raw.as_object() else {
            return tool_err("items 数组元素必须为对象");
        };
        let kind = obj.get("kind").and_then(|v| v.as_str()).unwrap_or("");
        match kind {
            "doc" => {
                let (resolved, canonical_root_id, root_name) =
                    match resolve_named_doc_root(&cfg, obj.get("rootId").and_then(|v| v.as_str())) {
                        Ok(v) => v,
                        Err(e) => return tool_err(e),
                    };
                let rel_path = match resolve_doc_rel_path_arg(
                    &resolved,
                    obj.get("relPath").and_then(|v| v.as_str()),
                ) {
                    Ok(p) => p,
                    Err(e) => return tool_err(e),
                };
                let full_check = match crate::docs::resolve_doc_path_in_root(&resolved, &rel_path) {
                    Ok((norm, full)) => {
                        if !full.exists() {
                            return tool_err(format!("未找到待删除文档或目录：{root_name} / {norm}"));
                        }
                        (norm, full.is_dir())
                    }
                    Err(e) => return tool_err(e),
                };
                let fp_key = format!("doc:{}:{}", canonical_root_id, full_check.0);
                if !seen_fp.insert(fp_key.clone()) {
                    continue;
                }
                let is_single = matches!(resolved, ResolvedDocRoot::ExternalFile { .. });
                let type_label = if full_check.1 {
                    "文件夹"
                } else if is_single {
                    "外部单文件（将移入系统回收站并解除挂载）"
                } else {
                    "文档"
                };
                summary_lines.push(format!(
                    "[{type_label}] {root_name} / {}（移入系统回收站）",
                    full_check.0
                ));
                fp_keys.push(fp_key);
                targets.push(ResolvedDeleteTarget::Doc {
                    root: resolved,
                    canonical_root_id,
                    root_name,
                    rel_path: full_check.0,
                    is_single_file_root: is_single,
                });
            }
            "task" => {
                let Some(id) = obj
                    .get("id")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                else {
                    return tool_err("删除待办必须提供 id");
                };
                let fp_key = format!("task:{id}");
                if !seen_fp.insert(fp_key.clone()) {
                    continue;
                }
                let found = ws.tasks.as_array().and_then(|arr| {
                    arr.iter()
                        .find(|t| is_record_active(t) && t.get("id").and_then(|v| v.as_str()) == Some(id))
                });
                let Some(task) = found else {
                    return tool_err(format!("未找到活跃待办 ID: {id}"));
                };
                let title = task
                    .get("title")
                    .and_then(|v| v.as_str())
                    .unwrap_or(id)
                    .to_string();
                summary_lines.push(format!("[待办] {title}（3 天软删除保护）"));
                fp_keys.push(fp_key);
                targets.push(ResolvedDeleteTarget::Task {
                    id: id.to_string(),
                    title,
                });
            }
            "project" => {
                let Some(id) = obj
                    .get("id")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                else {
                    return tool_err("删除项目必须提供 id");
                };
                let delete_tasks = obj
                    .get("deleteProjectTasks")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let fp_key = format!("project:{id}:{delete_tasks}");
                if !seen_fp.insert(fp_key.clone()) {
                    continue;
                }
                let found = ws.projects.as_array().and_then(|arr| {
                    arr.iter()
                        .find(|p| is_record_active(p) && p.get("id").and_then(|v| v.as_str()) == Some(id))
                });
                let Some(proj) = found else {
                    return tool_err(format!("未找到活跃项目 ID: {id}"));
                };
                let name = proj
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or(id)
                    .to_string();
                let mode_note = if delete_tasks {
                    "连同项目下待办一起软删除"
                } else {
                    "仅解绑保留待办"
                };
                summary_lines.push(format!("[项目] {name}（{mode_note}）"));
                fp_keys.push(fp_key);
                targets.push(ResolvedDeleteTarget::Project {
                    id: id.to_string(),
                    name,
                    delete_tasks,
                });
            }
            "note" => {
                let Some(id) = obj
                    .get("id")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                else {
                    return tool_err("删除灵感必须提供 id");
                };
                let fp_key = format!("note:{id}");
                if !seen_fp.insert(fp_key.clone()) {
                    continue;
                }
                let found = ws.notes.as_array().and_then(|arr| {
                    arr.iter()
                        .find(|n| is_record_active(n) && n.get("id").and_then(|v| v.as_str()) == Some(id))
                });
                let Some(note) = found else {
                    return tool_err(format!("未找到活跃灵感 ID: {id}"));
                };
                let preview: String = note
                    .get("text")
                    .and_then(|v| v.as_str())
                    .unwrap_or(id)
                    .chars()
                    .take(40)
                    .collect();
                summary_lines.push(format!("[灵感] {preview}（3 天软删除保护）"));
                fp_keys.push(fp_key);
                targets.push(ResolvedDeleteTarget::Note {
                    id: id.to_string(),
                    preview,
                });
            }
            "sticky" => {
                let Some(id) = obj
                    .get("id")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                else {
                    return tool_err("删除便签必须提供 id");
                };
                let fp_key = format!("sticky:{id}");
                if !seen_fp.insert(fp_key.clone()) {
                    continue;
                }
                let found = ws.stickies.as_array().and_then(|arr| {
                    arr.iter()
                        .find(|s| is_record_active(s) && s.get("id").and_then(|v| v.as_str()) == Some(id))
                });
                let Some(st) = found else {
                    return tool_err(format!("未找到活跃便签 ID: {id}"));
                };
                let preview: String = st
                    .get("content")
                    .and_then(|v| v.as_str())
                    .unwrap_or(id)
                    .chars()
                    .take(40)
                    .collect();
                summary_lines.push(format!("[桌面便签] {preview}（3 天软删除保护）"));
                fp_keys.push(fp_key);
                targets.push(ResolvedDeleteTarget::Sticky {
                    id: id.to_string(),
                    preview,
                });
            }
            _ => return tool_err(format!("不支持的删除类型 kind: {kind}")),
        }
    }

    fp_keys.sort();
    let mut hasher = Sha256::new();
    hasher.update(fp_keys.join("\n").as_bytes());
    let fingerprint = format!("{:x}", hasher.finalize());

    let confirm_required = {
        let guard = ctx.inner.lock().unwrap();
        guard.confirm_delete
    };
    let provided_token = args
        .get("confirmToken")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());

    if confirm_required {
        let now = now_ms();
        match provided_token {
            None => {
                let token = format!("del_{}", generate_mcp_hex(16));
                {
                    let mut guard = ctx.inner.lock().unwrap();
                    guard.pending_deletes.retain(|_, t| t.expires_at_ms > now);
                    if guard.pending_deletes.len() >= MAX_PENDING_DELETE_TICKETS {
                        guard.pending_deletes.clear();
                    }
                    guard.pending_deletes.insert(
                        token.clone(),
                        PendingDeleteTicket {
                            fingerprint,
                            issued_at_ms: now,
                            expires_at_ms: now + DELETE_CONFIRM_TTL_MS,
                        },
                    );
                }
                return tool_ok(json!({
                    "status": "confirmation_required",
                    "confirmToken": token,
                    "itemsCount": summary_lines.len(),
                    "minWaitSeconds": DELETE_CONFIRM_MIN_WAIT_MS / 1000,
                    "expiresInSeconds": DELETE_CONFIRM_TTL_MS / 1000,
                    "summary": summary_lines,
                    "safetyNote": "文档将移入系统回收站，待办/项目/灵感/便签保留 3 天软删除保护，绝不物理永久粉碎。",
                    "instruction": "⚠️ 必须立即停止工具调用！请将以上 summary 待删除明细完整展示给用户并询问是否确认删除。严禁在同一轮对话中自动核销 confirmToken（3 秒内连续自动提交将被服务端直接作废拦截）；仅在用户明确回复同意后，再携带完全相同的 items 与 confirmToken 重新调用 anchor_delete_items。",
                }));
            }
            Some(tok) => {
                let verify_err: Option<String> = {
                    let mut guard = ctx.inner.lock().unwrap();
                    guard.pending_deletes.retain(|_, t| t.expires_at_ms > now);
                    match guard.pending_deletes.remove(tok) {
                        None => Some("确认码无效或已过期，请重新发起删除请求以生成新的确认清单".to_string()),
                        Some(ticket) => {
                            if ticket.fingerprint != fingerprint {
                                Some("待删除目标与确认清单不一致，本次确认码已作废，请重新向用户确认".to_string())
                            } else if now.saturating_sub(ticket.issued_at_ms) < DELETE_CONFIRM_MIN_WAIT_MS {
                                Some("检测到确认码签发后不足 3 秒即自动连续提交（未等待用户阅读与回复），为防止误删该确认码已立即作废。请停止自动重试，先向用户完整展示待删清单并等待用户下一轮明确回复后再重新发起删除。".to_string())
                            } else {
                                None
                            }
                        }
                    }
                };
                if let Some(err) = verify_err {
                    return tool_err(err);
                }
            }
        }
    }

    // 正式安全执行删除（移入系统回收站或 3 天软删除墓碑）
    let now = now_ms();
    let mut deleted_details: Vec<String> = Vec::new();
    let mut touched_task_ids: BTreeSet<String> = BTreeSet::new();
    let mut touched_project_ids: BTreeSet<String> = BTreeSet::new();
    let mut touched_note_ids: BTreeSet<String> = BTreeSet::new();
    let mut updated_tasks: Vec<Value> = Vec::new();
    let mut updated_projects: Vec<Value> = Vec::new();
    let mut updated_notes: Vec<Value> = Vec::new();
    let mut updated_stickies: Vec<Value> = Vec::new();
    let mut docs_roots_touched: Vec<Option<String>> = Vec::new();
    let mut removed_single_roots: Vec<DocRootConfig> = Vec::new();

    {
        let _guard = ctx.hooks.shard_lock.lock().unwrap();
        let mut tasks_cache: Option<Vec<Value>> = None;
        let mut projects_cache: Option<Vec<Value>> = None;
        let mut notes_cache: Option<Vec<Value>> = None;

        for target in targets {
            match target {
                ResolvedDeleteTarget::Doc {
                    root,
                    canonical_root_id,
                    root_name,
                    rel_path,
                    is_single_file_root,
                } => {
                    if let Err(e) = delete_doc_entry_in_root(&root, &rel_path, &ctx.hooks.tracker) {
                        return tool_err(e);
                    }
                    if is_single_file_root {
                        let id_copy = canonical_root_id.clone();
                        let removed_holder: Arc<Mutex<Option<DocRootConfig>>> =
                            Arc::new(Mutex::new(None));
                        let holder_clone = removed_holder.clone();
                        let _ = (ctx.hooks.mutate_config)(Box::new(move |cfg_mut| {
                            let rem = unmount_doc_root(cfg_mut, &id_copy);
                            *holder_clone.lock().unwrap() = rem;
                        }));
                        let taken = removed_holder.lock().unwrap().take();
                        if let Some(rem) = taken {
                            removed_single_roots.push(rem);
                        }
                    }
                    if !root.is_external() {
                        let deleted_norm = rel_path.trim().replace('\\', "/").trim_matches('/').to_string();
                        let deleted_prefix = format!("{deleted_norm}/");
                        let _ = (ctx.hooks.mutate_config)(Box::new(move |cfg_mut| {
                            cfg_mut.pinned_docs.retain(|p| {
                                p != &deleted_norm && !p.starts_with(&deleted_prefix)
                            });
                        }));
                    }
                    let evt_root = if root.is_external() {
                        Some(canonical_root_id)
                    } else {
                        None
                    };
                    if !docs_roots_touched.contains(&evt_root) {
                        docs_roots_touched.push(evt_root);
                    }
                    deleted_details.push(format!("文档已移入回收站：{root_name} / {rel_path}"));
                }
                ResolvedDeleteTarget::Task { id, title } => {
                    if tasks_cache.is_none() {
                        tasks_cache = match read_shard_array(&data_dir, "tasks.json") {
                            Ok(v) => Some(v),
                            Err(e) => return tool_err(e),
                        };
                    }
                    if let Some(ref mut arr) = tasks_cache {
                        if let Some(item) = arr
                            .iter_mut()
                            .find(|t| t.get("id").and_then(|v| v.as_str()) == Some(id.as_str()))
                        {
                            if let Some(obj) = item.as_object_mut() {
                                obj.insert("deletedAt".into(), json!(now));
                                obj.insert("updatedAt".into(), json!(now));
                            }
                            touched_task_ids.insert(id);
                            deleted_details.push(format!("待办已软删除：{title}"));
                        }
                    }
                }
                ResolvedDeleteTarget::Project {
                    id,
                    name,
                    delete_tasks,
                } => {
                    if projects_cache.is_none() {
                        projects_cache = match read_shard_array(&data_dir, "projects.json") {
                            Ok(v) => Some(v),
                            Err(e) => return tool_err(e),
                        };
                    }
                    if let Some(ref mut arr) = projects_cache {
                        if let Some(item) = arr
                            .iter_mut()
                            .find(|p| p.get("id").and_then(|v| v.as_str()) == Some(id.as_str()))
                        {
                            if let Some(obj) = item.as_object_mut() {
                                obj.insert("deletedAt".into(), json!(now));
                                obj.insert("updatedAt".into(), json!(now));
                            }
                            touched_project_ids.insert(id.clone());
                        }
                    }
                    if tasks_cache.is_none() {
                        tasks_cache = match read_shard_array(&data_dir, "tasks.json") {
                            Ok(v) => Some(v),
                            Err(e) => return tool_err(e),
                        };
                    }
                    if let Some(ref mut t_arr) = tasks_cache {
                        for t in t_arr.iter_mut() {
                            if is_record_active(t)
                                && t.get("projectId").and_then(|v| v.as_str()) == Some(id.as_str())
                            {
                                if let Some(obj) = t.as_object_mut() {
                                    if delete_tasks {
                                        obj.insert("deletedAt".into(), json!(now));
                                    } else {
                                        obj.insert("projectId".into(), json!(""));
                                    }
                                    obj.insert("updatedAt".into(), json!(now));
                                }
                                if let Some(tid) = t.get("id").and_then(|v| v.as_str()) {
                                    touched_task_ids.insert(tid.to_string());
                                }
                            }
                        }
                    }
                    deleted_details.push(format!("项目已软删除：{name}"));
                }
                ResolvedDeleteTarget::Note { id, preview } => {
                    if notes_cache.is_none() {
                        notes_cache = match read_shard_array(&data_dir, "notes.json") {
                            Ok(v) => Some(v),
                            Err(e) => return tool_err(e),
                        };
                    }
                    if let Some(ref mut arr) = notes_cache {
                        if let Some(item) = arr
                            .iter_mut()
                            .find(|n| n.get("id").and_then(|v| v.as_str()) == Some(id.as_str()))
                        {
                            if let Some(obj) = item.as_object_mut() {
                                obj.insert("deletedAt".into(), json!(now));
                                obj.insert("updatedAt".into(), json!(now));
                            }
                            touched_note_ids.insert(id);
                            deleted_details.push(format!("灵感已软删除：{preview}"));
                        }
                    }
                }
                ResolvedDeleteTarget::Sticky { id, preview } => {
                    let existing_list = match read_shard_array(&data_dir, "stickies.json") {
                        Ok(v) => v,
                        Err(e) => return tool_err(e),
                    };
                    if let Some(mut st) = existing_list
                        .into_iter()
                        .find(|s| s.get("id").and_then(|v| v.as_str()) == Some(id.as_str()))
                    {
                        if let Some(obj) = st.as_object_mut() {
                            obj.insert("deletedAt".into(), json!(now));
                            obj.insert("updatedAt".into(), json!(now));
                        }
                        if let Ok(saved) = upsert_sticky_in_file(&data_dir, st, &ctx.hooks.tracker) {
                            updated_stickies.push(saved);
                            deleted_details.push(format!("便签已软删除：{preview}"));
                        }
                    }
                }
            }
        }

        if let Some(ref arr) = tasks_cache {
            if !touched_task_ids.is_empty() {
                if let Err(e) = write_shard_array(&data_dir, "tasks.json", arr, &ctx.hooks.tracker) {
                    return tool_err(e);
                }
                updated_tasks = arr
                    .iter()
                    .filter(|t| {
                        t.get("id")
                            .and_then(|v| v.as_str())
                            .map(|id| touched_task_ids.contains(id))
                            .unwrap_or(false)
                    })
                    .cloned()
                    .collect();
            }
        }
        if let Some(ref arr) = projects_cache {
            if !touched_project_ids.is_empty() {
                if let Err(e) = write_shard_array(&data_dir, "projects.json", arr, &ctx.hooks.tracker)
                {
                    return tool_err(e);
                }
                updated_projects = arr
                    .iter()
                    .filter(|p| {
                        p.get("id")
                            .and_then(|v| v.as_str())
                            .map(|id| touched_project_ids.contains(id))
                            .unwrap_or(false)
                    })
                    .cloned()
                    .collect();
            }
        }
        if let Some(ref arr) = notes_cache {
            if !touched_note_ids.is_empty() {
                if let Err(e) = write_shard_array(&data_dir, "notes.json", arr, &ctx.hooks.tracker) {
                    return tool_err(e);
                }
                updated_notes = arr
                    .iter()
                    .filter(|n| {
                        n.get("id")
                            .and_then(|v| v.as_str())
                            .map(|id| touched_note_ids.contains(id))
                            .unwrap_or(false)
                    })
                    .cloned()
                    .collect();
            }
        }
    }

    for rem in removed_single_roots {
        (ctx.hooks.on_external_root_removed)(rem);
    }
    for root_opt in docs_roots_touched {
        (ctx.hooks.on_docs_update)(root_opt);
    }
    if !updated_tasks.is_empty() {
        (ctx.hooks.on_shard_update)(ShardUpdateEvent {
            shard: "tasks".to_string(),
            items: updated_tasks,
        });
    }
    if !updated_projects.is_empty() {
        (ctx.hooks.on_shard_update)(ShardUpdateEvent {
            shard: "projects".to_string(),
            items: updated_projects,
        });
    }
    if !updated_notes.is_empty() {
        (ctx.hooks.on_shard_update)(ShardUpdateEvent {
            shard: "notes".to_string(),
            items: updated_notes,
        });
    }
    for st in updated_stickies {
        (ctx.hooks.on_sticky_changed)(st, Some(false));
    }

    let audit_summary = if deleted_details.len() == 1 {
        deleted_details[0].clone()
    } else {
        format!("批量删除 {} 项：{}", deleted_details.len(), deleted_details[0])
    };
    record_audit(
        ctx,
        client_name,
        "anchor_delete_items",
        "delete",
        audit_summary,
        None,
        None,
        None,
    );

    tool_ok(json!({
        "status": "deleted",
        "deletedCount": deleted_details.len(),
        "details": deleted_details,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::doc_roots::mount_folder_root;
    use axum::body::Body;
    use axum::http::Request;
    use tempfile::TempDir;
    use tower::ServiceExt;

    /// 构造测试用隔离工作区、外部挂载文件夹与 MCP 上下文
    fn build_test_context(confirm_delete: bool) -> (TempDir, TempDir, Arc<Mutex<AppConfig>>, Arc<McpHttpContext>) {
        let ws_tmp = TempDir::new().unwrap();
        let ext_tmp = TempDir::new().unwrap();
        let cache_dir = ws_tmp.path().join(".test-cache");
        fs::create_dir_all(ws_tmp.path().join("docs/技术方案")).unwrap();
        fs::create_dir_all(ext_tmp.path().join("plans")).unwrap();
        fs::write(ext_tmp.path().join("plans/old-plan.md"), "# 旧计划\n内容\n").unwrap();

        let mut cfg = AppConfig::default_with_dir(ws_tmp.path().to_path_buf());
        cfg.mcp_enabled = true;
        cfg.mcp_token = "test-secret-token-123456".to_string();
        cfg.mcp_confirm_delete = confirm_delete;
        mount_folder_root(&mut cfg, ext_tmp.path()).unwrap();
        let cfg_arc = Arc::new(Mutex::new(cfg.clone()));

        let cfg_for_read = cfg_arc.clone();
        let cfg_for_mut = cfg_arc.clone();
        let hooks = McpHostHooks {
            config_provider: Arc::new(move || cfg_for_read.lock().unwrap().clone()),
            mutate_config: Arc::new(move |f| {
                let mut g = cfg_for_mut.lock().unwrap();
                f(&mut g);
                Ok(())
            }),
            tracker: SelfWriteTracker::default(),
            shard_lock: Arc::new(Mutex::new(())),
            cache_dir,
            on_shard_update: Arc::new(|_| {}),
            on_docs_update: Arc::new(|_| {}),
            on_docs_links_rewritten: Arc::new(|_| {}),
            on_external_root_removed: Arc::new(|_| {}),
            on_external_watcher_sync: Arc::new(|| {}),
            on_sticky_changed: Arc::new(|_, _| {}),
            on_status_change: Arc::new(|_| {}),
        };
        let state = McpServerState::new(&cfg, hooks);
        (ws_tmp, ext_tmp, cfg_arc, state.ctx)
    }

    #[tokio::test]
    async fn auth_and_origin_guards_block_unauthorized_and_cross_site_requests() {
        let (_ws, _ext, _cfg, ctx) = build_test_context(true);
        let app = build_mcp_router(ctx);

        // 缺少令牌应返回 401
        let req = Request::builder()
            .method("POST")
            .uri("/mcp")
            .header(CONTENT_TYPE, "application/json")
            .body(Body::from(r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#))
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

        // 非本地 Origin 即使带正确令牌也应返回 403
        let req2 = Request::builder()
            .method("POST")
            .uri("/mcp")
            .header(ORIGIN, "https://evil.example.com")
            .header(AUTHORIZATION, "Bearer test-secret-token-123456")
            .header(CONTENT_TYPE, "application/json")
            .body(Body::from(r#"{"jsonrpc":"2.0","id":2,"method":"ping"}"#))
            .unwrap();
        let resp2 = app.clone().oneshot(req2).await.unwrap();
        assert_eq!(resp2.status(), StatusCode::FORBIDDEN);

        // 正确令牌与本地 Origin 正常握手 initialize
        let req3 = Request::builder()
            .method("POST")
            .uri("/mcp")
            .header(ORIGIN, "http://127.0.0.1:39127")
            .header(AUTHORIZATION, "Bearer test-secret-token-123456")
            .header(CONTENT_TYPE, "application/json")
            .body(Body::from(
                r#"{"jsonrpc":"2.0","id":3,"method":"initialize","params":{"protocolVersion":"2025-03-26","clientInfo":{"name":"codex","version":"1.0"}}}"#,
            ))
            .unwrap();
        let resp3 = app.oneshot(req3).await.unwrap();
        assert_eq!(resp3.status(), StatusCode::OK);
        assert!(resp3.headers().contains_key("mcp-session-id"));
    }

    #[test]
    fn archive_doc_requires_directory_selection_then_writes_to_workspace_and_external_root() {
        let (_ws, ext, cfg_arc, ctx) = build_test_context(true);
        let ext_root_id = cfg_arc.lock().unwrap().doc_roots[0].id.clone();

        // 1. 未传 confirmedRootId 时拒绝盲写，返回目录待选列表（含工作区与外部根）
        let first = execute_mcp_tool(
            &ctx,
            "codex",
            "anchor_archive_doc",
            json!({
                "title": "登录令牌修复计划",
                "content": "# 登录令牌修复计划\n- [ ] 检查过期逻辑\n",
                "docType": "bugfix-plan"
            }),
        );
        let sc = first.get("structuredContent").unwrap();
        assert_eq!(sc.get("status").and_then(|v| v.as_str()), Some("directory_selection_required"));
        let roots = sc.get("roots").and_then(|v| v.as_array()).unwrap();
        assert_eq!(roots.len(), 2);

        // 2. 用户选定外部挂载文件夹并顺手新建子目录后成功沉淀，并更新最近常用目录
        let second = execute_mcp_tool(
            &ctx,
            "codex",
            "anchor_archive_doc",
            json!({
                "title": "登录令牌修复计划",
                "content": "# 登录令牌修复计划\n- [ ] 检查过期逻辑\n",
                "docType": "bugfix-plan",
                "confirmedRootId": ext_root_id,
                "confirmedDir": "plans",
                "createSubdir": "2026-12"
            }),
        );
        let sc2 = second.get("structuredContent").unwrap();
        assert_eq!(sc2.get("status").and_then(|v| v.as_str()), Some("archived"));
        assert!(ext.path().join("plans/2026-12/登录令牌修复计划.md").is_file());

        // 3. 再次拉取目录清单时，刚才使用的外部子目录置顶出现在 recentDirs
        let targets = execute_mcp_tool(&ctx, "codex", "anchor_list_doc_targets", json!({}));
        let recent = targets["structuredContent"]["recentDirs"].as_array().unwrap();
        assert_eq!(recent.len(), 1);
        assert_eq!(recent[0]["relDir"].as_str(), Some("plans/2026-12"));
    }

    #[test]
    fn delete_items_enforces_two_phase_and_blocks_fast_auto_confirm_while_bypass_works() {
        let (_ws, _ext, _cfg, ctx) = build_test_context(true);

        // 先创建一条待办
        let created = execute_mcp_tool(
            &ctx,
            "codex",
            "anchor_upsert_tasks",
            json!({ "tasks": [{ "note": "测试待删除任务\n- [ ] 子项", "prio": 1 }] }),
        );
        let task_id = created["structuredContent"]["tasks"][0]["id"]
            .as_str()
            .unwrap()
            .to_string();

        // 1. 首次调用返回 confirmation_required 与 confirmToken
        let phase1 = execute_mcp_tool(
            &ctx,
            "codex",
            "anchor_delete_items",
            json!({ "items": [{ "kind": "task", "id": task_id }] }),
        );
        let sc1 = &phase1["structuredContent"];
        assert_eq!(sc1["status"].as_str(), Some("confirmation_required"));
        let token = sc1["confirmToken"].as_str().unwrap().to_string();

        // 2. 同轮毫秒级立刻核销应被 3 秒防自动确认锁直接拦截并作废令牌
        let too_fast = execute_mcp_tool(
            &ctx,
            "codex",
            "anchor_delete_items",
            json!({
                "items": [{ "kind": "task", "id": task_id }],
                "confirmToken": token
            }),
        );
        assert_eq!(too_fast["isError"].as_bool(), Some(true));

        // 3. 重新签发并模拟超过 3 秒人工确认间隔后，可成功执行软删除
        let phase1_retry = execute_mcp_tool(
            &ctx,
            "codex",
            "anchor_delete_items",
            json!({ "items": [{ "kind": "task", "id": task_id }] }),
        );
        let token2 = phase1_retry["structuredContent"]["confirmToken"]
            .as_str()
            .unwrap()
            .to_string();
        {
            let mut g = ctx.inner.lock().unwrap();
            if let Some(ticket) = g.pending_deletes.get_mut(&token2) {
                ticket.issued_at_ms = ticket.issued_at_ms.saturating_sub(4_000);
            }
        }
        let phase2 = execute_mcp_tool(
            &ctx,
            "codex",
            "anchor_delete_items",
            json!({
                "items": [{ "kind": "task", "id": task_id }],
                "confirmToken": token2
            }),
        );
        assert_eq!(phase2["isError"].as_bool(), Some(false));
        assert_eq!(phase2["structuredContent"]["status"].as_str(), Some("deleted"));

        // 4. 关闭「删除需二次确认」开关后，应允许一步直接删除
        let (_ws2, _ext2, _cfg2, ctx_bypass) = build_test_context(false);
        let c2 = execute_mcp_tool(
            &ctx_bypass,
            "claude",
            "anchor_notes",
            json!({ "action": "create", "text": "直接删除测试灵感", "tags": ["test"] }),
        );
        let note_id = c2["structuredContent"]["note"]["id"].as_str().unwrap().to_string();
        let direct_del = execute_mcp_tool(
            &ctx_bypass,
            "claude",
            "anchor_delete_items",
            json!({ "items": [{ "kind": "note", "id": note_id }] }),
        );
        assert_eq!(direct_del["isError"].as_bool(), Some(false));
        assert_eq!(direct_del["structuredContent"]["status"].as_str(), Some("deleted"));
    }

    #[test]
    fn external_doc_edit_saves_history_and_cross_root_search_works() {
        let (_ws, _ext, cfg_arc, ctx) = build_test_context(true);
        let ext_root_id = cfg_arc.lock().unwrap().doc_roots[0].id.clone();

        // 编辑外部挂载文档并验证自动留存历史快照
        let edited = execute_mcp_tool(
            &ctx,
            "codex",
            "anchor_edit_doc",
            json!({
                "rootId": ext_root_id,
                "relPath": "plans/old-plan.md",
                "mode": "append",
                "content": "## 验证结论\nAnchorCrossRootMarker 通过"
            }),
        );
        assert_eq!(edited["isError"].as_bool(), Some(false));
        assert_eq!(
            edited["structuredContent"]["historySnapshotSaved"].as_bool(),
            Some(true)
        );

        // 跨根全文检索应命中刚追加的内容
        let searched = execute_mcp_tool(
            &ctx,
            "codex",
            "anchor_search",
            json!({ "query": "AnchorCrossRootMarker", "scope": "docs" }),
        );
        let docs = searched["structuredContent"]["docs"].as_array().unwrap();
        assert_eq!(docs.len(), 1);
        assert_eq!(docs[0]["rootId"].as_str(), Some(ext_root_id.as_str()));

        // 按章节读取刚追加的章节
        let read_sec = execute_mcp_tool(
            &ctx,
            "codex",
            "anchor_read_doc",
            json!({
                "rootId": ext_root_id,
                "relPath": "plans/old-plan.md",
                "heading": "验证结论"
            }),
        );
        assert_eq!(read_sec["isError"].as_bool(), Some(false));
        assert!(read_sec["structuredContent"]["content"]
            .as_str()
            .unwrap()
            .contains("AnchorCrossRootMarker"));

        // 校验周期复盘汇总工具可正常返回统计结构
        let review = execute_mcp_tool(&ctx, "codex", "anchor_review_summary", json!({ "range": "week" }));
        assert_eq!(review["isError"].as_bool(), Some(false));
        assert!(review["structuredContent"]["stats"].is_object());
    }

    #[tokio::test]
    async fn full_protocol_lifecycle_external_single_file_and_legacy_sse_guard() {
        use crate::doc_roots::mount_file_root;

        let (ws_tmp, _ext_tmp, cfg_arc, ctx) = build_test_context(true);
        // 挂载一个外部单文件根，验证读取/编辑/省略 oldPath 重命名且不出现在目录选择列表中
        let single_dir = TempDir::new().unwrap();
        let single_file = single_dir.path().join("api-spec.md");
        fs::write(&single_file, "# 接口规范\n初版内容\n").unwrap();
        let single_root_id = {
            let mut cfg = cfg_arc.lock().unwrap();
            let res = mount_file_root(&mut cfg, &single_file).unwrap();
            res.root.unwrap().id
        };

        let app = build_mcp_router(ctx.clone());

        // 1. notifications/initialized 应返回 202 Accepted
        let notif_req = Request::builder()
            .method("POST")
            .uri("/mcp")
            .header(AUTHORIZATION, "Bearer test-secret-token-123456")
            .header(CONTENT_TYPE, "application/json")
            .body(Body::from(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#))
            .unwrap();
        let notif_resp = app.clone().oneshot(notif_req).await.unwrap();
        assert_eq!(notif_resp.status(), StatusCode::ACCEPTED);

        // 2. tools/list 应精确暴露 16 个工具，严禁包含剪贴板或截图工具
        let list_req = Request::builder()
            .method("POST")
            .uri("/mcp")
            .header(AUTHORIZATION, "Bearer test-secret-token-123456")
            .header(CONTENT_TYPE, "application/json")
            .body(Body::from(r#"{"jsonrpc":"2.0","id":10,"method":"tools/list"}"#))
            .unwrap();
        let list_resp = app.clone().oneshot(list_req).await.unwrap();
        assert_eq!(list_resp.status(), StatusCode::OK);
        let list_bytes = axum::body::to_bytes(list_resp.into_body(), 1024 * 1024)
            .await
            .unwrap();
        let list_json: Value = serde_json::from_slice(&list_bytes).unwrap();
        let tools = list_json["result"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 16);
        for t in tools {
            let name = t["name"].as_str().unwrap();
            assert!(!name.contains("clipboard"));
            assert!(!name.contains("screenshot"));
        }

        // 3. 无效旧版 SSE sessionId 必须先返 404 不执行写入
        let bad_sse_req = Request::builder()
            .method("POST")
            .uri("/mcp/message?sessionId=nonexistent")
            .header(AUTHORIZATION, "Bearer test-secret-token-123456")
            .header(CONTENT_TYPE, "application/json")
            .body(Body::from(
                r#"{"jsonrpc":"2.0","id":11,"method":"tools/call","params":{"name":"anchor_notes","arguments":{"action":"create","text":"should-not-save"}}}"#,
            ))
            .unwrap();
        let bad_sse_resp = app.oneshot(bad_sse_req).await.unwrap();
        assert_eq!(bad_sse_resp.status(), StatusCode::NOT_FOUND);
        assert!(!ws_tmp.path().join("notes.json").exists());

        // 4. 外部单文件根应被目录选择列表过滤，但支持省略 relPath 读取/编辑与省略 oldPath 重命名
        let targets = execute_mcp_tool(&ctx, "codex", "anchor_list_doc_targets", json!({}));
        let roots = targets["structuredContent"]["roots"].as_array().unwrap();
        assert!(roots.iter().all(|r| r["rootId"].as_str() != Some(single_root_id.as_str())));

        let read_single = execute_mcp_tool(
            &ctx,
            "codex",
            "anchor_read_doc",
            json!({ "rootId": single_root_id }),
        );
        assert_eq!(read_single["isError"].as_bool(), Some(false));
        assert!(read_single["structuredContent"]["content"]
            .as_str()
            .unwrap()
            .contains("初版内容"));

        let rename_single = execute_mcp_tool(
            &ctx,
            "codex",
            "anchor_organize_doc",
            json!({
                "action": "rename_or_move",
                "rootId": single_root_id,
                "newPath": "api-spec-v2.md"
            }),
        );
        assert_eq!(rename_single["isError"].as_bool(), Some(false));
        assert!(single_dir.path().join("api-spec-v2.md").is_file());
    }
}
