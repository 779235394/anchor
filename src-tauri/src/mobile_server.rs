use crate::docs::{
    create_doc_folder, delete_doc_entry, list_docs_tree, migrate_doc_history_on_rename,
    read_doc_file, record_doc_history_snapshot, rename_doc_entry_with_rewrites, resolve_doc_path,
    search_docs, write_doc_file, DocEntry, DocFileContent,
};
use crate::mobile_tunnel::{TunnelHandle, TunnelStatus};
use crate::storage::{
    atomic_write_text, ensure_daily_snapshot, infer_mime_type, load_workspace,
    resolve_attachment_path, save_attachment_bytes, SelfWriteTracker,
};
use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Multipart, Path as AxumPath, Query, State};
use axum::http::header::{
    ACCEPT_ENCODING, CACHE_CONTROL, CONTENT_ENCODING, CONTENT_LENGTH, CONTENT_TYPE, COOKIE, ETAG,
    IF_NONE_MATCH, SET_COOKIE, USER_AGENT, VARY,
};
use flate2::write::GzEncoder;
use flate2::Compression;
use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{ColorType, GenericImageView, ImageFormat};
use sha2::{Digest, Sha256};
use std::io::{Cursor, Read as _, Write as _};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, patch, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::convert::Infallible;
use std::fs;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::net::TcpListener;
use tokio::sync::{broadcast, oneshot, watch};

const SESSION_COOKIE_NAME: &str = "anchor_mobile_sid";
const CSRF_HEADER_NAME: &str = "x-anchor-client";
const CSRF_HEADER_VALUE: &str = "mobile";
const CLIENT_ID_HEADER_NAME: &str = "x-anchor-client-id";
const MOBILE_THUMB_MAX_EDGE: u32 = 480;
const MOBILE_THUMB_MAX_FILES: usize = 200;
const ATTACHMENT_STREAM_CHUNK_BYTES: usize = 64 * 1024;
const PAIR_TOKEN_TTL_MS: u64 = 5 * 60 * 1000;
/// 移动端会话滑动空闲过期时长（7 天）与绝对过期上限（30 天）
const SESSION_IDLE_TTL_MS: u64 = 7 * 24 * 60 * 60 * 1000;
const SESSION_MAX_TTL_MS: u64 = 30 * 24 * 60 * 60 * 1000;
const MAX_IMAGE_UPLOAD_BYTES: usize = 15 * 1024 * 1024;
const ALLOWED_PROJECT_COLORS: &[&str] = &[
    "blue", "indigo", "purple", "pink", "orange", "green", "teal", "slate",
];
const ALLOWED_IMAGE_EXTS: &[&str] = &[
    "png", "jpg", "jpeg", "webp", "gif", "heic", "heif", "avif", "bmp",
];
/// 仅允许安全光栅图以 `inline` 内联展示，阻断 `.svg`/`.html` 等可执行格式在同源触发脚本注入
const INLINE_SAFE_ATTACHMENT_MIMES: &[&str] = &[
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "image/avif",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MobileSessionInfo {
    pub id: String,
    pub device_name: String,
    pub client_ip: String,
    pub paired_at: u64,
    pub last_seen_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MobileServerStatus {
    pub running: bool,
    pub port: u16,
    pub base_url: Option<String>,
    pub pair_url: Option<String>,
    pub pair_expires_at: Option<u64>,
    pub pair_consumed: bool,
    pub tunnel: TunnelStatus,
    pub sessions: Vec<MobileSessionInfo>,
    pub auto_stop_minutes: u32,
    pub last_activity_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MobileShardUpdateEvent {
    pub shard: String,
    pub items: Vec<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MobileUiPrefs {
    pub lang: String,
    pub ui_accent: String,
    pub ui_skin: String,
    pub theme: String,
}

#[derive(Debug, Clone)]
pub struct StaticAsset {
    pub bytes: Vec<u8>,
    pub mime: String,
}

pub type DataDirProvider = Arc<dyn Fn() -> PathBuf + Send + Sync>;
pub type UiPrefsProvider = Arc<dyn Fn() -> MobileUiPrefs + Send + Sync>;
pub type StaticAssetLoader = Arc<dyn Fn(&str) -> Option<StaticAsset> + Send + Sync>;
pub type ShardEventEmitter = Arc<dyn Fn(MobileShardUpdateEvent) + Send + Sync>;
pub type DocsEventEmitter = Arc<dyn Fn() + Send + Sync>;
pub type DocsLinksRewrittenEmitter = Arc<dyn Fn(Vec<String>) + Send + Sync>;
pub type StatusEventEmitter = Arc<dyn Fn(MobileServerStatus) + Send + Sync>;

struct StoredSession {
    public_id: String,
    device_key: Option<String>,
    device_name: String,
    os_family: String,
    device_model: Option<String>,
    client_ip: String,
    paired_at: u64,
    last_seen_at: u64,
}

struct PairingTicket {
    token: String,
    expires_at: u64,
    consumed: bool,
}

struct ServerInner {
    running: bool,
    /// 启动防重入锁标记，避免并发调用 `start()` 重复绑定端口和启动双隧道
    starting: bool,
    port: u16,
    auto_stop_minutes: u32,
    last_activity_at: Option<u64>,
    pairing: Option<PairingTicket>,
    sessions: HashMap<String, StoredSession>,
    tunnel: Option<TunnelHandle>,
    tunnel_status: TunnelStatus,
    shutdown_tx: Option<oneshot::Sender<()>>,
}

pub struct MobileHttpContext {
    inner: Mutex<ServerInner>,
    data_dir: DataDirProvider,
    ui_prefs: UiPrefsProvider,
    tracker: SelfWriteTracker,
    shard_lock: Arc<Mutex<()>>,
    asset_loader: StaticAssetLoader,
    on_shard_update: ShardEventEmitter,
    on_docs_update: DocsEventEmitter,
    on_docs_links_rewritten: DocsLinksRewrittenEmitter,
    on_status_change: StatusEventEmitter,
    sse_tx: broadcast::Sender<String>,
    /// 停服取消信号通道，用于瞬间终止所有活跃 SSE 长连接防止优雅停机阻塞
    sse_stop_tx: watch::Sender<bool>,
    /// 移动端静态文本资源 gzip 压缩缓存（按资源路径缓存压缩字节，避免重复压缩）
    gzip_cache: Mutex<HashMap<String, Vec<u8>>>,
    /// 移动端图片缩略图本机缓存目录（位于 `<app_cache_dir>/mobile-thumbs`，绝不进入 `<dataDir>`）
    thumb_cache_dir: PathBuf,
}

pub struct MobileServerState {
    ctx: Arc<MobileHttpContext>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn generate_random_hex(num_bytes: usize) -> String {
    let mut buf = vec![0u8; num_bytes];
    if getrandom::getrandom(&mut buf).is_err() {
        // Fallback entropy only if OS CSPRNG fails (should never happen on macOS/Windows)
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        for (i, b) in buf.iter_mut().enumerate() {
            *b = ((nanos >> ((i % 16) * 4)) as u8) ^ ((i as u8).wrapping_mul(37));
        }
    }
    let mut out = String::with_capacity(num_bytes * 2);
    for b in buf {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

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

fn parse_cookie_value(headers: &HeaderMap, name: &str) -> Option<String> {
    let cookie_header = headers.get(COOKIE)?.to_str().ok()?;
    for part in cookie_header.split(';') {
        let trimmed = part.trim();
        if let Some((k, v)) = trimmed.split_once('=') {
            if k.trim() == name {
                let val = v.trim();
                if !val.is_empty() {
                    return Some(val.to_string());
                }
            }
        }
    }
    None
}

fn extract_client_ip(headers: &HeaderMap) -> String {
    if let Some(cf) = headers.get("cf-connecting-ip").and_then(|v| v.to_str().ok()) {
        let trimmed = cf.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    if let Some(xff) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
        if let Some(first) = xff.split(',').next() {
            let trimmed = first.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    "Local / LAN".to_string()
}

fn is_https_request(headers: &HeaderMap, base_url: Option<&str>) -> bool {
    if let Some(proto) = headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
    {
        if proto.eq_ignore_ascii_case("https") {
            return true;
        }
    }
    base_url
        .map(|u| u.starts_with("https://"))
        .unwrap_or(false)
}

fn infer_os_and_model(ua: &str) -> (String, Option<String>) {
    let os = if ua.contains("iPhone") {
        "iPhone"
    } else if ua.contains("iPad") {
        "iPad"
    } else if ua.contains("HarmonyOS") || ua.contains("OpenHarmony") {
        "HarmonyOS"
    } else if ua.contains("Android") {
        "Android"
    } else if ua.contains("Macintosh") {
        "Mac"
    } else if ua.contains("Windows") {
        "Windows"
    } else {
        "Mobile"
    };

    // Best-effort extraction of Android/HarmonyOS hardware model inside `(...)` UA segment
    let model = if matches!(os, "Android" | "HarmonyOS") {
        ua.find('(')
            .and_then(|s| ua[s + 1..].find(')').map(|e| &ua[s + 1..s + 1 + e]))
            .and_then(|inside| {
                inside
                    .split(';')
                    .map(|p| p.trim())
                    .filter(|p| {
                        !p.is_empty()
                            && !p.eq_ignore_ascii_case("linux")
                            && !p.eq_ignore_ascii_case("u")
                            && !p.eq_ignore_ascii_case("k")
                            && !p.starts_with("Android")
                            && !p.starts_with("HarmonyOS")
                            && !p.starts_with("OpenHarmony")
                            && !p.starts_with("zh-")
                            && !p.starts_with("en-")
                    })
                    .last()
                    .map(|raw| raw.split("Build/").next().unwrap_or(raw).trim().to_string())
                    .filter(|m| m.len() >= 2 && m.len() <= 32)
            })
    } else {
        None
    };

    (os.to_string(), model)
}

fn infer_device_name(headers: &HeaderMap, provided: Option<&str>) -> (String, String, Option<String>) {
    let ua = headers
        .get(USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let (os, model) = infer_os_and_model(ua);

    if let Some(raw) = provided {
        let clean: String = raw
            .trim()
            .chars()
            .filter(|c| !c.is_control())
            .take(48)
            .collect();
        if !clean.is_empty() {
            return (clean, os, model);
        }
    }

    let browser = if ua.contains("MicroMessenger") {
        "WeChat"
    } else if ua.contains("Edg") {
        "Edge"
    } else if ua.contains("CriOS") || (ua.contains("Chrome") && !ua.contains("Edg")) {
        "Chrome"
    } else if ua.contains("Firefox") || ua.contains("FxiOS") {
        "Firefox"
    } else if ua.contains("Safari") {
        "Safari"
    } else {
        "Browser"
    };
    (format!("{os} · {browser}"), os, model)
}

fn is_phone_family(os: &str) -> bool {
    matches!(os, "iPhone" | "Android" | "HarmonyOS" | "Mobile")
}

/// Determines whether an incoming pairing session belongs to the same physical phone/browser
/// as an existing session so re-scanning merges cleanly instead of creating duplicate entries.
fn is_same_device_session(
    existing_sid: &str,
    existing: &StoredSession,
    incoming_cookie_sid: Option<&str>,
    incoming_device_key: Option<&str>,
    incoming_device_name: &str,
    incoming_os: &str,
    incoming_model: Option<&str>,
    incoming_ip: &str,
) -> bool {
    if incoming_cookie_sid.is_some_and(|sid| sid == existing_sid) {
        return true;
    }
    if let (Some(a), Some(b)) = (existing.device_key.as_deref(), incoming_device_key) {
        if !a.is_empty() && !b.is_empty() {
            // 双方均携带持久化设备标识时严格按标识判定，避免同局域网两台同款手机因同 IP/OS 互相顶号
            return a == b;
        }
    }
    if !incoming_ip.is_empty() && existing.client_ip == incoming_ip {
        if existing.device_name == incoming_device_name {
            return true;
        }
        // Same phone switching between WeChat WebView and system browser (e.g. Chrome/Safari)
        if is_phone_family(&existing.os_family) && is_phone_family(incoming_os) {
            let compatible_os = existing.os_family == incoming_os
                || existing.os_family == "Mobile"
                || incoming_os == "Mobile"
                || (matches!(existing.os_family.as_str(), "Android" | "HarmonyOS")
                    && matches!(incoming_os, "Android" | "HarmonyOS"));
            let compatible_model = match (existing.device_model.as_deref(), incoming_model) {
                (Some(a), Some(b)) => a.eq_ignore_ascii_case(b),
                _ => true,
            };
            if compatible_os && compatible_model {
                return true;
            }
        }
    }
    false
}

fn infer_static_mime(path: &str) -> String {
    let lower = path.to_lowercase();
    if lower.ends_with(".html") {
        "text/html; charset=utf-8"
    } else if lower.ends_with(".js") || lower.ends_with(".mjs") {
        "application/javascript; charset=utf-8"
    } else if lower.ends_with(".css") {
        "text/css; charset=utf-8"
    } else if lower.ends_with(".json") {
        "application/json; charset=utf-8"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".ico") {
        "image/x-icon"
    } else if lower.ends_with(".woff2") {
        "font/woff2"
    } else if lower.ends_with(".woff") {
        "font/woff"
    } else {
        "application/octet-stream"
    }
    .to_string()
}

pub fn default_dist_asset_loader() -> StaticAssetLoader {
    Arc::new(|key: &str| {
        let mut candidates = Vec::new();
        if let Ok(manifest_dir) = std::env::var("CARGO_MANIFEST_DIR") {
            candidates.push(PathBuf::from(manifest_dir).join("..").join("dist").join(key));
        }
        candidates.push(
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("..")
                .join("dist")
                .join(key),
        );
        if let Ok(cwd) = std::env::current_dir() {
            candidates.push(cwd.join("dist").join(key));
        }
        for path in candidates {
            if path.is_file() {
                if let Ok(bytes) = fs::read(&path) {
                    return Some(StaticAsset {
                        bytes,
                        mime: infer_static_mime(key),
                    });
                }
            }
        }
        None
    })
}

/// 判断单个移动端会话是否已超过空闲 TTL 或绝对生存上限
fn is_session_expired(sess: &StoredSession, now: u64) -> bool {
    now.saturating_sub(sess.last_seen_at) > SESSION_IDLE_TTL_MS
        || now.saturating_sub(sess.paired_at) > SESSION_MAX_TTL_MS
}

/// 清理服务端内存中已过期的移动端会话
fn purge_expired_sessions(inner: &mut ServerInner, now: u64) {
    inner.sessions.retain(|_, sess| !is_session_expired(sess, now));
}

fn snapshot_status_locked(inner: &ServerInner) -> MobileServerStatus {
    let base_url = if inner.running {
        inner.tunnel_status.public_url.clone()
    } else {
        None
    };

    let now = now_ms();
    let (pair_url, pair_expires_at, pair_consumed) = match &inner.pairing {
        Some(ticket) => {
            let expired = now >= ticket.expires_at;
            let url = if !ticket.consumed && !expired {
                base_url
                    .as_ref()
                    .map(|b| format!("{b}/?pair={}", ticket.token))
            } else {
                None
            };
            (url, Some(ticket.expires_at), ticket.consumed)
        }
        None => (None, None, false),
    };

    let mut sessions: Vec<MobileSessionInfo> = inner
        .sessions
        .values()
        .filter(|s| !is_session_expired(s, now))
        .map(|s| MobileSessionInfo {
            id: s.public_id.clone(),
            device_name: s.device_name.clone(),
            client_ip: s.client_ip.clone(),
            paired_at: s.paired_at,
            last_seen_at: s.last_seen_at,
        })
        .collect();
    sessions.sort_by(|a, b| b.paired_at.cmp(&a.paired_at));

    MobileServerStatus {
        running: inner.running,
        port: inner.port,
        base_url,
        pair_url,
        pair_expires_at,
        pair_consumed,
        tunnel: inner.tunnel_status.clone(),
        sessions,
        auto_stop_minutes: inner.auto_stop_minutes,
        last_activity_at: inner.last_activity_at,
    }
}

impl MobileHttpContext {
    fn status_snapshot(&self) -> MobileServerStatus {
        let mut guard = self.inner.lock().unwrap();
        purge_expired_sessions(&mut guard, now_ms());
        snapshot_status_locked(&guard)
    }

    fn emit_status(&self) {
        let st = self.status_snapshot();
        (self.on_status_change)(st);
    }

    fn verify_session(&self, headers: &HeaderMap) -> Result<String, StatusCode> {
        let sid = parse_cookie_value(headers, SESSION_COOKIE_NAME).ok_or(StatusCode::UNAUTHORIZED)?;
        let now = now_ms();
        let mut guard = self.inner.lock().unwrap();
        if let Some(sess) = guard.sessions.get_mut(&sid) {
            if is_session_expired(sess, now) {
                guard.sessions.remove(&sid);
                return Err(StatusCode::UNAUTHORIZED);
            }
            sess.last_seen_at = now;
            guard.last_activity_at = Some(now);
            Ok(sid)
        } else {
            Err(StatusCode::UNAUTHORIZED)
        }
    }

    fn verify_csrf(headers: &HeaderMap) -> Result<(), StatusCode> {
        let val = headers
            .get(CSRF_HEADER_NAME)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        if val.eq_ignore_ascii_case(CSRF_HEADER_VALUE) {
            Ok(())
        } else {
            Err(StatusCode::FORBIDDEN)
        }
    }

    fn broadcast_sse(&self, kind: &str) {
        self.broadcast_sse_with_origin(kind, None);
    }

    /// 向已连接的移动端广播变更事件；除 `auth-revoked` 控制消息外均采用 JSON 载荷携带可选来源端标识以跳过自写回环
    fn broadcast_sse_with_origin(&self, kind: &str, origin: Option<&str>) {
        let payload = if kind == "auth-revoked" || kind.starts_with("auth-revoked:") {
            kind.to_string()
        } else if let Some(cid) = origin.filter(|s| !s.is_empty()) {
            json!({ "kind": kind, "origin": cid }).to_string()
        } else {
            json!({ "kind": kind }).to_string()
        };
        let _ = self.sse_tx.send(payload);
    }
}

/// 从请求头提取发起写入的移动端标签页标识（用于 SSE 跳过自写回环）
fn extract_client_id(headers: &HeaderMap) -> Option<String> {
    let raw = headers.get(CLIENT_ID_HEADER_NAME)?.to_str().ok()?.trim();
    if raw.is_empty() || raw.len() > 64 {
        return None;
    }
    if raw
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        Some(raw.to_string())
    } else {
        None
    }
}

impl MobileServerState {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        initial_auto_stop_minutes: u32,
        data_dir: DataDirProvider,
        ui_prefs: UiPrefsProvider,
        tracker: SelfWriteTracker,
        shard_lock: Arc<Mutex<()>>,
        asset_loader: StaticAssetLoader,
        on_shard_update: ShardEventEmitter,
        on_docs_update: DocsEventEmitter,
        on_docs_links_rewritten: DocsLinksRewrittenEmitter,
        on_status_change: StatusEventEmitter,
        thumb_cache_dir: PathBuf,
    ) -> Self {
        let (sse_tx, _) = broadcast::channel::<String>(64);
        let (sse_stop_tx, _) = watch::channel::<bool>(false);
        let ctx = Arc::new(MobileHttpContext {
            inner: Mutex::new(ServerInner {
                running: false,
                starting: false,
                port: 21890,
                auto_stop_minutes: initial_auto_stop_minutes,
                last_activity_at: None,
                pairing: None,
                sessions: HashMap::new(),
                tunnel: None,
                tunnel_status: TunnelStatus::default(),
                shutdown_tx: None,
            }),
            data_dir,
            ui_prefs,
            tracker,
            shard_lock,
            asset_loader,
            on_shard_update,
            on_docs_update,
            on_docs_links_rewritten,
            on_status_change,
            sse_tx,
            sse_stop_tx,
            gzip_cache: Mutex::new(HashMap::new()),
            thumb_cache_dir,
        });
        Self { ctx }
    }

    pub fn get_status(&self) -> MobileServerStatus {
        self.ctx.status_snapshot()
    }

    pub fn is_running(&self) -> bool {
        self.ctx.inner.lock().unwrap().running
    }

    pub fn broadcast_external_change(&self, kind: &str) {
        if self.is_running() {
            self.ctx.broadcast_sse(kind);
        }
    }

    pub fn start(&self, auto_stop_minutes: Option<u32>) -> Result<MobileServerStatus, String> {
        {
            let mut guard = self.ctx.inner.lock().unwrap();
            if let Some(mins) = auto_stop_minutes {
                guard.auto_stop_minutes = mins;
            }
            if guard.running || guard.starting {
                return Ok(snapshot_status_locked(&guard));
            }
            guard.starting = true;
        }

        let (std_listener, bound_port) = match bind_available_port(21890) {
            Ok(v) => v,
            Err(e) => {
                let mut guard = self.ctx.inner.lock().unwrap();
                guard.starting = false;
                return Err(e);
            }
        };
        let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();
        let now = now_ms();
        // 重置 SSE 停服取消信号
        let _ = self.ctx.sse_stop_tx.send(false);

        {
            let mut guard = self.ctx.inner.lock().unwrap();
            guard.running = true;
            guard.starting = false;
            guard.port = bound_port;
            guard.last_activity_at = Some(now);
            guard.pairing = Some(PairingTicket {
                token: generate_random_hex(32),
                expires_at: now + PAIR_TOKEN_TTL_MS,
                consumed: false,
            });
            guard.shutdown_tx = Some(shutdown_tx);
            guard.tunnel_status = TunnelStatus::default();
        }

        let ctx_for_server = self.ctx.clone();
        tauri::async_runtime::spawn(async move {
            let _ = std_listener.set_nonblocking(true);
            let Ok(listener) = TcpListener::from_std(std_listener) else {
                return;
            };
            let app = build_router(ctx_for_server.clone());

            let ctx_watchdog = ctx_for_server.clone();
            let watchdog = tokio::spawn(async move {
                let mut interval = tokio::time::interval(Duration::from_secs(20));
                loop {
                    interval.tick().await;
                    let (should_stop, pruned_sessions) = {
                        let mut guard = ctx_watchdog.inner.lock().unwrap();
                        if !guard.running {
                            break;
                        }
                        let now = now_ms();
                        // 定时巡检同步剔除已过期的移动端会话，确保桌面端设备列表自动刷新
                        let before_len = guard.sessions.len();
                        purge_expired_sessions(&mut guard, now);
                        let pruned = guard.sessions.len() != before_len;
                        let stop = if guard.auto_stop_minutes == 0 {
                            false
                        } else if let Some(last) = guard.last_activity_at {
                            let limit_ms = (guard.auto_stop_minutes as u64) * 60 * 1000;
                            now.saturating_sub(last) >= limit_ms
                        } else {
                            false
                        };
                        (stop, pruned)
                    };
                    if should_stop {
                        stop_context(&ctx_watchdog);
                        break;
                    }
                    if pruned_sessions {
                        ctx_watchdog.emit_status();
                    }
                }
            });

            let _ = axum::serve(listener, app)
                .with_graceful_shutdown(async move {
                    let _ = shutdown_rx.await;
                })
                .await;
            watchdog.abort();
        });

        self.start_tunnel_for_port(bound_port);

        let st = self.ctx.status_snapshot();
        (self.ctx.on_status_change)(st.clone());
        Ok(st)
    }

    fn start_tunnel_for_port(&self, port: u16) {
        let old = {
            let mut guard = self.ctx.inner.lock().unwrap();
            guard.tunnel.take()
        };
        if let Some(t) = old {
            t.stop();
        }

        let ctx_cb = self.ctx.clone();
        let on_change = Arc::new(move |ts: TunnelStatus| {
            let status_snapshot = {
                let mut guard = ctx_cb.inner.lock().unwrap();
                if !guard.running {
                    return;
                }
                guard.tunnel_status = ts;
                snapshot_status_locked(&guard)
            };
            (ctx_cb.on_status_change)(status_snapshot);
        });

        match TunnelHandle::spawn(port, on_change) {
            Ok(handle) => {
                let mut guard = self.ctx.inner.lock().unwrap();
                guard.tunnel_status = handle.current_status();
                guard.tunnel = Some(handle);
            }
            Err(err) => {
                let code = if err.contains("cloudflared") && err.contains("未找到") {
                    "tunnel_binary_missing"
                } else {
                    "tunnel_spawn_failed"
                };
                let mut guard = self.ctx.inner.lock().unwrap();
                guard.tunnel_status = TunnelStatus {
                    state: "error".to_string(),
                    public_url: None,
                    error: Some(err),
                    error_code: Some(code.to_string()),
                    binary_path: None,
                };
            }
        }
    }

    pub fn retry_tunnel(&self) -> MobileServerStatus {
        let now = now_ms();
        let port = {
            let mut guard = self.ctx.inner.lock().unwrap();
            if !guard.running {
                return snapshot_status_locked(&guard);
            }
            guard.pairing = Some(PairingTicket {
                token: generate_random_hex(32),
                expires_at: now + PAIR_TOKEN_TTL_MS,
                consumed: false,
            });
            guard.last_activity_at = Some(now);
            guard.port
        };
        self.start_tunnel_for_port(port);
        let st = self.ctx.status_snapshot();
        (self.ctx.on_status_change)(st.clone());
        st
    }

    pub fn set_auto_stop_minutes(&self, minutes: u32) -> MobileServerStatus {
        {
            let mut guard = self.ctx.inner.lock().unwrap();
            guard.auto_stop_minutes = minutes;
            if guard.running {
                guard.last_activity_at = Some(now_ms());
            }
        }
        let st = self.ctx.status_snapshot();
        (self.ctx.on_status_change)(st.clone());
        st
    }

    pub fn stop(&self) -> MobileServerStatus {
        stop_context(&self.ctx)
    }

    pub fn refresh_pairing(&self) -> MobileServerStatus {
        let now = now_ms();
        {
            let mut guard = self.ctx.inner.lock().unwrap();
            if guard.running {
                guard.pairing = Some(PairingTicket {
                    token: generate_random_hex(32),
                    expires_at: now + PAIR_TOKEN_TTL_MS,
                    consumed: false,
                });
                guard.last_activity_at = Some(now);
            }
        }
        let st = self.ctx.status_snapshot();
        (self.ctx.on_status_change)(st.clone());
        st
    }

    /// 吊销单个或全部移动端会话；定向吊销时广播 `auth-revoked:<publicId>`，避免误踢其他在线设备
    pub fn revoke_session(&self, session_id: Option<&str>, revoke_all: bool) -> MobileServerStatus {
        let broadcast_event = {
            let mut guard = self.ctx.inner.lock().unwrap();
            if revoke_all {
                guard.sessions.clear();
                Some("auth-revoked".to_string())
            } else if let Some(pub_id) = session_id {
                guard.sessions.retain(|_, v| v.public_id != pub_id);
                Some(format!("auth-revoked:{pub_id}"))
            } else {
                None
            }
        };
        if let Some(evt) = broadcast_event {
            self.ctx.broadcast_sse(&evt);
        }
        let st = self.ctx.status_snapshot();
        (self.ctx.on_status_change)(st.clone());
        st
    }
}

fn stop_context(ctx: &Arc<MobileHttpContext>) -> MobileServerStatus {
    let (shutdown_tx, tunnel) = {
        let mut guard = ctx.inner.lock().unwrap();
        guard.running = false;
        guard.starting = false;
        guard.pairing = None;
        guard.sessions.clear();
        guard.last_activity_at = None;
        guard.tunnel_status = TunnelStatus::default();
        (guard.shutdown_tx.take(), guard.tunnel.take())
    };
    // 先广播停服并触发 SSE 取消令牌，确保全部活跃长连接立刻释放，避免阻塞 `with_graceful_shutdown`
    ctx.broadcast_sse("auth-revoked");
    let _ = ctx.sse_stop_tx.send(true);
    if let Some(t) = tunnel {
        t.stop();
    }
    if let Some(tx) = shutdown_tx {
        let _ = tx.send(());
    }
    let st = ctx.status_snapshot();
    (ctx.on_status_change)(st.clone());
    st
}

fn bind_available_port(preferred: u16) -> Result<(std::net::TcpListener, u16), String> {
    let base = if preferred >= 1024 { preferred } else { 21890 };
    for offset in 0..=25u16 {
        let port = base.saturating_add(offset);
        // Bind strictly to loopback 127.0.0.1 so external access flows solely through the encrypted HTTPS tunnel
        let addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port);
        if let Ok(listener) = std::net::TcpListener::bind(addr) {
            return Ok((listener, port));
        }
    }
    Err("无法绑定本地回环端口，请稍后重试。".to_string())
}

// ================= AXUM ROUTER & HANDLERS =================

pub fn build_router(ctx: Arc<MobileHttpContext>) -> Router {
    let upload_route = Router::new()
        .route("/api/attachments/upload", post(api_upload_attachment))
        .layer(DefaultBodyLimit::max(MAX_IMAGE_UPLOAD_BYTES + 1024 * 1024));

    Router::new()
        // Static mobile web bundle (strict allowlist)
        .route("/", get(serve_mobile_index))
        .route("/mobile", get(serve_mobile_index))
        .route("/mobile.html", get(serve_mobile_index))
        .route("/app-icon.png", get(serve_app_icon))
        .route("/assets/{*path}", get(serve_static_asset))
        // Auth & health
        .route("/api/health", get(api_health))
        .route("/api/auth/pair", post(api_pair))
        .route("/api/auth/session", get(api_session))
        .route("/api/auth/logout", post(api_logout))
        // 工作区初始化、按分片增量拉取与事件流推送
        .route("/api/bootstrap", get(api_bootstrap))
        .route("/api/shard/{shard}", get(api_get_shard))
        .route("/api/events", get(api_events))
        // Tasks CRUD
        .route("/api/tasks", post(api_create_task))
        .route("/api/tasks/{id}", patch(api_update_task).delete(api_delete_task))
        // Projects CRUD
        .route("/api/projects", post(api_create_project))
        .route(
            "/api/projects/{id}",
            patch(api_update_project).delete(api_delete_project),
        )
        // Notes CRUD
        .route("/api/notes", post(api_create_note))
        .route("/api/notes/{id}", patch(api_update_note).delete(api_delete_note))
        // Knowledge Base Docs
        .route("/api/docs/tree", get(api_docs_tree))
        .route("/api/docs/search", get(api_docs_search))
        .route("/api/docs/file", get(api_docs_read).put(api_docs_write))
        .route("/api/docs/folder", post(api_docs_create_folder))
        .route("/api/docs/rename", post(api_docs_rename))
        .route("/api/docs/entry", delete(api_docs_delete))
        // Attachments read
        .route("/api/attachments/{filename}", get(api_read_attachment))
        .merge(upload_route)
        .with_state(ctx)
}

fn json_error(status: StatusCode, msg: impl Into<String>) -> Response {
    (status, Json(json!({ "error": msg.into() }))).into_response()
}

/// 返回带稳定机器码 `code` 的错误 JSON 响应，便于移动端按界面语言精确双语映射
fn json_error_code(status: StatusCode, code: &str, msg: impl Into<String>) -> Response {
    (status, Json(json!({ "code": code, "error": msg.into() }))).into_response()
}

/// 判断客户端请求头是否接受 gzip 编码压缩
fn accepts_gzip(headers: &HeaderMap) -> bool {
    let Some(raw) = headers.get(ACCEPT_ENCODING).and_then(|v| v.to_str().ok()) else {
        return false;
    };
    raw.split(',').any(|item| {
        let mut parts = item.split(';').map(str::trim);
        let enc = parts.next().unwrap_or("");
        if !enc.eq_ignore_ascii_case("gzip") {
            return false;
        }
        for param in parts {
            if let Some(q) = param.strip_prefix("q=") {
                if q.trim().parse::<f32>().ok() == Some(0.0) {
                    return false;
                }
            }
        }
        true
    })
}

/// 判断静态资产 MIME 类型是否适合启用 gzip 文本压缩
fn is_compressible_mime(mime: &str) -> bool {
    let lower = mime.to_ascii_lowercase();
    lower.starts_with("text/")
        || lower.contains("javascript")
        || lower.contains("json")
        || lower.contains("svg")
}

/// 对静态资源字节按需执行 gzip 压缩，支持不可变资源路径级缓存（最多 64 项防内存增长）
fn encode_gzip_cached(
    ctx: &MobileHttpContext,
    cache_key: Option<&str>,
    raw: &[u8],
) -> Option<Vec<u8>> {
    if raw.len() < 512 {
        return None;
    }
    if let Some(key) = cache_key {
        if let Ok(guard) = ctx.gzip_cache.lock() {
            if let Some(hit) = guard.get(key) {
                return Some(hit.clone());
            }
        }
    }
    let mut encoder = GzEncoder::new(Vec::with_capacity(raw.len() / 2), Compression::default());
    encoder.write_all(raw).ok()?;
    let compressed = encoder.finish().ok()?;
    if compressed.len() >= raw.len() {
        return None;
    }
    if let Some(key) = cache_key {
        if let Ok(mut guard) = ctx.gzip_cache.lock() {
            if guard.len() >= 64 {
                guard.clear();
            }
            guard.insert(key.to_string(), compressed.clone());
        }
    }
    Some(compressed)
}

// --- Static assets ---

/// 响应移动端入口页面 `mobile.html`，按请求头自动协商 gzip 压缩并附加安全响应头
async fn serve_mobile_index(
    State(ctx): State<Arc<MobileHttpContext>>,
    headers: HeaderMap,
) -> Response {
    match (ctx.asset_loader)("mobile.html") {
        Some(asset) => {
            let mut builder = Response::builder()
                .status(StatusCode::OK)
                .header(CONTENT_TYPE, "text/html; charset=utf-8")
                .header(CACHE_CONTROL, "no-store")
                .header(VARY, "Accept-Encoding")
                .header("x-content-type-options", "nosniff")
                .header("x-frame-options", "DENY")
                .header(
                    "content-security-policy",
                    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
                );
            let body = if accepts_gzip(&headers) {
                if let Some(gz) = encode_gzip_cached(&ctx, None, &asset.bytes) {
                    builder = builder.header(CONTENT_ENCODING, "gzip");
                    Body::from(gz)
                } else {
                    Body::from(asset.bytes)
                }
            } else {
                Body::from(asset.bytes)
            };
            builder
                .body(body)
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
        }
        None => Response::builder()
            .status(StatusCode::SERVICE_UNAVAILABLE)
            .header(CONTENT_TYPE, "text/html; charset=utf-8")
            .body(Body::from(
                "<!doctype html><meta charset='utf-8'><title>Anchor Mobile</title><body style='font-family:-apple-system,sans-serif;padding:32px;color:#333'><h3>Anchor 移动端页面尚未构建</h3><p>开发模式下请先在项目目录执行 <code>pnpm build</code>，然后刷新本页。</p></body>",
            ))
            .unwrap(),
    }
}

async fn serve_app_icon(State(ctx): State<Arc<MobileHttpContext>>) -> Response {
    match (ctx.asset_loader)("app-icon.png") {
        Some(asset) => Response::builder()
            .status(StatusCode::OK)
            .header(CONTENT_TYPE, "image/png")
            .header(CACHE_CONTROL, "public, max-age=86400")
            .body(Body::from(asset.bytes))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

/// 响应移动端构建产物静态资源，启用路径安全校验、不可变长缓存与 gzip 内存缓存
async fn serve_static_asset(
    State(ctx): State<Arc<MobileHttpContext>>,
    headers: HeaderMap,
    AxumPath(subpath): AxumPath<String>,
) -> Response {
    let trimmed = subpath.trim_start_matches('/');
    if trimmed.is_empty()
        || trimmed.contains("..")
        || trimmed.contains('\\')
        || trimmed.starts_with('.')
    {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let key = format!("assets/{trimmed}");
    match (ctx.asset_loader)(&key) {
        Some(asset) => {
            let mut builder = Response::builder()
                .status(StatusCode::OK)
                .header(CONTENT_TYPE, asset.mime.as_str())
                .header(CACHE_CONTROL, "public, max-age=31536000, immutable")
                .header(VARY, "Accept-Encoding")
                .header("x-content-type-options", "nosniff");
            let body = if accepts_gzip(&headers) && is_compressible_mime(&asset.mime) {
                if let Some(gz) = encode_gzip_cached(&ctx, Some(&key), &asset.bytes) {
                    builder = builder.header(CONTENT_ENCODING, "gzip");
                    Body::from(gz)
                } else {
                    Body::from(asset.bytes)
                }
            } else {
                Body::from(asset.bytes)
            };
            builder
                .body(body)
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
        }
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

// --- Auth & Health ---

async fn api_health() -> impl IntoResponse {
    Json(json!({ "ok": true, "app": "Anchor" }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairRequest {
    token: String,
    device_name: Option<String>,
    device_key: Option<String>,
}

async fn api_pair(
    State(ctx): State<Arc<MobileHttpContext>>,
    headers: HeaderMap,
    Json(req): Json<PairRequest>,
) -> Response {
    let now = now_ms();
    let client_ip = extract_client_ip(&headers);
    let existing_cookie_sid = parse_cookie_value(&headers, SESSION_COOKIE_NAME);
    let device_key = clean_opt_str(req.device_key).map(|k| k.chars().take(64).collect::<String>());
    let (device_name, os_family, device_model) =
        infer_device_name(&headers, req.device_name.as_deref());

    let (secret_sid, public_id, https) = {
        let mut guard = ctx.inner.lock().unwrap();
        let Some(ticket) = guard.pairing.as_mut() else {
            return json_error_code(
                StatusCode::UNAUTHORIZED,
                "pair_invalid",
                "配对码无效，请重新扫描桌面端二维码",
            );
        };
        if ticket.consumed {
            return json_error_code(
                StatusCode::UNAUTHORIZED,
                "pair_consumed",
                "配对码已被使用，请在电脑端点击「刷新二维码」后重扫",
            );
        }
        if now >= ticket.expires_at {
            return json_error_code(
                StatusCode::UNAUTHORIZED,
                "pair_expired",
                "配对码已过期，请在电脑端刷新二维码后重扫",
            );
        }
        if !constant_time_eq(ticket.token.trim(), req.token.trim()) {
            return json_error_code(
                StatusCode::UNAUTHORIZED,
                "pair_mismatch",
                "配对码不匹配，请重新扫描桌面端二维码",
            );
        }

        ticket.consumed = true;

        // Deduplicate & merge any previous session(s) from the same phone/browser
        guard.sessions.retain(|sid, existing| {
            !is_same_device_session(
                sid,
                existing,
                existing_cookie_sid.as_deref(),
                device_key.as_deref(),
                &device_name,
                &os_family,
                device_model.as_deref(),
                &client_ip,
            )
        });

        let secret_sid = generate_random_hex(32);
        let public_id = generate_random_hex(8);
        guard.sessions.insert(
            secret_sid.clone(),
            StoredSession {
                public_id: public_id.clone(),
                device_key,
                device_name: device_name.clone(),
                os_family,
                device_model,
                client_ip,
                paired_at: now,
                last_seen_at: now,
            },
        );
        guard.last_activity_at = Some(now);
        let base_url = snapshot_status_locked(&guard).base_url;
        let https = is_https_request(&headers, base_url.as_deref());
        (secret_sid, public_id, https)
    };

    ctx.emit_status();

    let cookie = if https {
        format!("{SESSION_COOKIE_NAME}={secret_sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800; Secure")
    } else {
        format!("{SESSION_COOKIE_NAME}={secret_sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800")
    };

    let mut resp = Json(json!({
        "ok": true,
        "sessionId": public_id,
        "deviceName": device_name
    }))
    .into_response();
    if let Ok(val) = HeaderValue::from_str(&cookie) {
        resp.headers_mut().insert(SET_COOKIE, val);
    }
    resp
}

async fn api_session(State(ctx): State<Arc<MobileHttpContext>>, headers: HeaderMap) -> Response {
    let prefs = (ctx.ui_prefs)();
    let Some(sid) = parse_cookie_value(&headers, SESSION_COOKIE_NAME) else {
        return Json(json!({ "authenticated": false, "prefs": prefs })).into_response();
    };
    let now = now_ms();
    let mut guard = ctx.inner.lock().unwrap();
    if let Some(sess) = guard.sessions.get_mut(&sid) {
        if is_session_expired(sess, now) {
            guard.sessions.remove(&sid);
            return Json(json!({ "authenticated": false, "prefs": prefs })).into_response();
        }
        sess.last_seen_at = now;
        let name = sess.device_name.clone();
        let pid = sess.public_id.clone();
        guard.last_activity_at = Some(now);
        Json(json!({
            "authenticated": true,
            "sessionId": pid,
            "deviceName": name,
            "prefs": prefs,
        }))
        .into_response()
    } else {
        Json(json!({ "authenticated": false, "prefs": prefs })).into_response()
    }
}

async fn api_logout(State(ctx): State<Arc<MobileHttpContext>>, headers: HeaderMap) -> Response {
    if let Err(code) = MobileHttpContext::verify_csrf(&headers) {
        return json_error_code(code, "csrf_missing", "Missing client header");
    }
    if let Some(sid) = parse_cookie_value(&headers, SESSION_COOKIE_NAME) {
        let mut guard = ctx.inner.lock().unwrap();
        guard.sessions.remove(&sid);
    }
    ctx.emit_status();
    let mut resp = Json(json!({ "ok": true })).into_response();
    resp.headers_mut().insert(
        SET_COOKIE,
        HeaderValue::from_static("anchor_mobile_sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0"),
    );
    resp
}

// --- Bootstrap & SSE ---

async fn api_bootstrap(State(ctx): State<Arc<MobileHttpContext>>, headers: HeaderMap) -> Response {
    if let Err(code) = ctx.verify_session(&headers) {
        return json_error_code(code, "unauthorized", "会话未授权或已失效");
    }
    let dir = (ctx.data_dir)();
    let prefs = (ctx.ui_prefs)();

    let loaded = tokio::task::spawn_blocking(move || {
        let workspace = load_workspace(&dir)?;
        let docs_tree: Vec<DocEntry> = list_docs_tree(&dir).unwrap_or_default();
        Ok::<_, String>((workspace, docs_tree))
    })
    .await;

    let (workspace, docs_tree) = match loaded {
        Ok(Ok(pair)) => pair,
        Ok(Err(e)) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(e) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, format!("读取工作区失败: {e}")),
    };

    Json(json!({
        "prefs": prefs,
        "meta": workspace.meta,
        "tasks": workspace.tasks,
        "projects": workspace.projects,
        "notes": workspace.notes,
        "docsTree": docs_tree,
        "serverTime": now_ms(),
    }))
    .into_response()
}

/// 移动端单分片增量同步接口（`tasks` / `projects` / `notes` / `meta` / `docsTree` / `prefs`），避免全量 bootstrap 重拉
async fn api_get_shard(
    State(ctx): State<Arc<MobileHttpContext>>,
    headers: HeaderMap,
    AxumPath(shard): AxumPath<String>,
) -> Response {
    if let Err(code) = ctx.verify_session(&headers) {
        return json_error_code(code, "unauthorized", "会话未授权或已失效");
    }
    if shard == "prefs" {
        let prefs = (ctx.ui_prefs)();
        return Json(json!({
            "shard": "prefs",
            "data": prefs,
            "serverTime": now_ms(),
        }))
        .into_response();
    }
    if !matches!(
        shard.as_str(),
        "tasks" | "projects" | "notes" | "meta" | "docsTree"
    ) {
        return json_error(StatusCode::BAD_REQUEST, format!("不支持的数据分片: {shard}"));
    }

    let dir = (ctx.data_dir)();
    let shard_name = shard.clone();
    let shard_lock = ctx.shard_lock.clone();
    let loaded = tokio::task::spawn_blocking(move || -> Result<Value, String> {
        let _guard = shard_lock.lock().unwrap();
        match shard_name.as_str() {
            "tasks" => Ok(Value::Array(read_shard_array(&dir, "tasks.json")?)),
            "projects" => Ok(Value::Array(read_shard_array(&dir, "projects.json")?)),
            "notes" => Ok(Value::Array(read_shard_array(&dir, "notes.json")?)),
            "meta" => {
                let full = dir.join("meta.json");
                if !full.is_file() {
                    return Ok(json!({}));
                }
                let raw = fs::read_to_string(&full)
                    .map_err(|e| format!("读取 meta.json 失败: {e}"))?;
                serde_json::from_str::<Value>(&raw)
                    .map_err(|e| format!("解析 meta.json 失败: {e}"))
            }
            "docsTree" => {
                let tree = list_docs_tree(&dir)?;
                serde_json::to_value(tree).map_err(|e| format!("序列化文档树失败: {e}"))
            }
            _ => Err(format!("不支持的数据分片: {shard_name}")),
        }
    })
    .await;

    match loaded {
        Ok(Ok(data)) => Json(json!({
            "shard": shard,
            "data": data,
            "serverTime": now_ms(),
        }))
        .into_response(),
        Ok(Err(e)) => json_error(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(e) => json_error(StatusCode::INTERNAL_SERVER_ERROR, format!("读取分片失败: {e}")),
    }
}

async fn api_events(
    State(ctx): State<Arc<MobileHttpContext>>,
    headers: HeaderMap,
) -> Result<Sse<impl futures_util::Stream<Item = Result<Event, Infallible>>>, Response> {
    if let Err(code) = ctx.verify_session(&headers) {
        return Err(json_error(code, "会话未授权或已失效"));
    }
    let rx = ctx.sse_tx.subscribe();
    let stop_rx = ctx.sse_stop_tx.subscribe();
    let stream = futures_util::stream::unfold((rx, stop_rx), |(mut rx, mut stop_rx)| async move {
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
                        Ok(kind) => {
                            return Some((Ok(Event::default().event("sync").data(kind)), (rx, stop_rx)));
                        }
                        Err(broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(broadcast::error::RecvError::Closed) => return None,
                    }
                }
            }
        }
    });
    Ok(Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(15)).text("ping")))
}

// --- Atomic JSON Shard Helpers ---

fn read_shard_array(data_dir: &Path, filename: &str) -> Result<Vec<Value>, String> {
    let full = data_dir.join(filename);
    if !full.is_file() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(&full)
        .map_err(|e| format!("读取 {filename} 失败: {e}"))?;
    let val: Value = serde_json::from_str(&raw)
        .map_err(|e| format!("解析 {filename} 失败: {e}"))?;
    Ok(val.as_array().cloned().unwrap_or_default())
}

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

fn valid_status(s: &str) -> Option<&'static str> {
    match s {
        "todo" => Some("todo"),
        "doing" => Some("doing"),
        "confirm" => Some("confirm"),
        "done" => Some("done"),
        _ => None,
    }
}

fn valid_prio(p: u64) -> u64 {
    p.clamp(1, 4)
}

fn normalize_tags(raw: Vec<String>) -> Vec<String> {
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

/// 校验合法 `HH:MM`（00:00 ~ 23:59）时间格式并返回分钟数，避免非零填充串按字典序误判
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

/// 校验任务开始/结束时间段合法性（两者均非空时要求均为合法 `HH:MM` 且结束时间晚于开始时间）
fn validate_time_range(start_time: Option<&str>, end_time: Option<&str>) -> Result<(), &'static str> {
    let st = start_time.filter(|s| !s.is_empty());
    let et = end_time.filter(|s| !s.is_empty());
    if let (Some(s), Some(e)) = (st, et) {
        let Some(sm) = parse_hhmm_minutes(s) else {
            return Err("开始时间格式无效，应为 HH:MM");
        };
        let Some(em) = parse_hhmm_minutes(e) else {
            return Err("结束时间格式无效，应为 HH:MM");
        };
        if em <= sm {
            return Err("结束时间必须晚于开始时间");
        }
    }
    Ok(())
}

/// 按 RFC 5987 构造全 ASCII 安全的 `Content-Disposition: attachment` 响应头，避免中文文件名触发 HeaderValue 500
fn build_attachment_content_disposition(filename: &str) -> String {
    let clean: String = filename
        .chars()
        .filter(|c| !matches!(c, '"' | '\\' | '\r' | '\n' | ';') && !c.is_control())
        .collect();
    let effective = if clean.is_empty() { "attachment.bin" } else { clean.as_str() };

    let ascii_fallback: String = effective
        .chars()
        .map(|c| {
            if c.is_ascii() && (c as u8) >= 0x20 && (c as u8) <= 0x7E {
                c
            } else {
                '_'
            }
        })
        .collect();
    let ascii_name = if ascii_fallback.trim_matches('_').is_empty() {
        "attachment.bin"
    } else {
        ascii_fallback.as_str()
    };

    let mut utf8_encoded = String::with_capacity(effective.len() * 3);
    for &b in effective.as_bytes() {
        let unreserved = b.is_ascii_alphanumeric()
            || matches!(b, b'-' | b'_' | b'.' | b'~');
        if unreserved {
            utf8_encoded.push(b as char);
        } else {
            utf8_encoded.push_str(&format!("%{b:02X}"));
        }
    }
    format!("attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{utf8_encoded}")
}

fn clean_opt_str(v: Option<String>) -> Option<String> {
    v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// 从任务正文首行提取纯文本标题；不再将附件名反向写回 title，纯附件任务由展示层兜底渲染
fn derive_task_title_from_body(note: &str) -> String {
    for raw_line in note.lines() {
        let mut s = raw_line.trim();
        // Strip common Markdown prefixes for clean single-line summary
        s = s.trim_start_matches('#').trim();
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

// --- Tasks CRUD ---

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateTaskPayload {
    id: Option<String>,
    title: Option<String>,
    note: Option<String>,
    prio: Option<u64>,
    status: Option<String>,
    due: Option<String>,
    start_date: Option<String>,
    start_time: Option<String>,
    end_time: Option<String>,
    project_id: Option<String>,
    attachments: Option<Vec<Value>>,
}

async fn api_create_task(
    State(ctx): State<Arc<MobileHttpContext>>,
    headers: HeaderMap,
    Json(req): Json<CreateTaskPayload>,
) -> Response {
    if let Err(code) = MobileHttpContext::verify_csrf(&headers) {
        return json_error(code, "Missing client header");
    }
    if let Err(code) = ctx.verify_session(&headers) {
        return json_error(code, "会话未授权或已失效");
    }
    let attachments = req.attachments.unwrap_or_default();
    let raw_note = req.note.unwrap_or_default();
    let explicit_title = req.title.unwrap_or_default().trim().to_string();
    let title = if !explicit_title.is_empty() {
        explicit_title
    } else {
        derive_task_title_from_body(&raw_note)
    };
    let final_note = if raw_note.trim().is_empty() {
        title.clone()
    } else {
        raw_note
    };
    if title.is_empty() && final_note.trim().is_empty() && attachments.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "待办内容不能为空");
    }

    let now = now_ms();
    let id = clean_opt_str(req.id).unwrap_or_else(|| format!("m-{}", generate_random_hex(8)));
    let status = req
        .status
        .as_deref()
        .and_then(valid_status)
        .unwrap_or("todo");
    let done = status == "done";
    let done_at = if done { Some(now) } else { None };
    let prio = valid_prio(req.prio.unwrap_or(2));
    let mut due = req.due.unwrap_or_default().trim().to_string();
    let mut start_date = req.start_date.unwrap_or_default().trim().to_string();
    if !start_date.is_empty() && !due.is_empty() && start_date > due {
        due = start_date.clone();
    } else if !start_date.is_empty() && due.is_empty() {
        due = start_date.clone();
        start_date.clear();
    }

    let mut obj = serde_json::Map::new();
    obj.insert("id".into(), json!(id));
    obj.insert("title".into(), json!(title));
    obj.insert("note".into(), json!(final_note));
    obj.insert("prio".into(), json!(prio));
    obj.insert("status".into(), json!(status));
    obj.insert("due".into(), json!(due));
    if !start_date.is_empty() {
        obj.insert("startDate".into(), json!(start_date));
    }
    let start_time = clean_opt_str(req.start_time);
    let end_time = clean_opt_str(req.end_time);
    if let Err(msg) = validate_time_range(start_time.as_deref(), end_time.as_deref()) {
        return json_error(StatusCode::BAD_REQUEST, msg);
    }
    if let Some(st) = start_time {
        obj.insert("startTime".into(), json!(st));
    }
    if let Some(et) = end_time {
        obj.insert("endTime".into(), json!(et));
    }
    obj.insert("done".into(), json!(done));
    obj.insert("doneAt".into(), json!(done_at));
    obj.insert(
        "projectId".into(),
        json!(req.project_id.unwrap_or_default().trim().to_string()),
    );
    obj.insert("rolls".into(), json!(0));
    obj.insert("carriedDate".into(), Value::Null);
    obj.insert("attachments".into(), json!(attachments));
    obj.insert("createdAt".into(), json!(now));
    obj.insert("updatedAt".into(), json!(now));
    let item = Value::Object(obj);

    let origin = extract_client_id(&headers);
    let dir = (ctx.data_dir)();
    let shard_lock = ctx.shard_lock.clone();
    let tracker = ctx.tracker.clone();
    let item_for_disk = item.clone();
    let write_res = tokio::task::spawn_blocking(move || -> Result<(), String> {
        let _guard = shard_lock.lock().unwrap();
        let mut items = read_shard_array(&dir, "tasks.json")?;
        items.insert(0, item_for_disk);
        write_shard_array(&dir, "tasks.json", &items, &tracker)
    })
    .await;
    match write_res {
        Ok(Ok(())) => {}
        Ok(Err(e)) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(e) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, format!("写入待办失败: {e}")),
    }

    (ctx.on_shard_update)(MobileShardUpdateEvent {
        shard: "tasks".to_string(),
        items: vec![item.clone()],
    });
    ctx.broadcast_sse_with_origin("tasks", origin.as_deref());
    (StatusCode::CREATED, Json(item)).into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateTaskPayload {
    title: Option<String>,
    note: Option<String>,
    prio: Option<u64>,
    status: Option<String>,
    done: Option<bool>,
    due: Option<String>,
    start_date: Option<String>,
    start_time: Option<String>,
    end_time: Option<String>,
    project_id: Option<String>,
    attachments: Option<Vec<Value>>,
}

async fn api_update_task(
    State(ctx): State<Arc<MobileHttpContext>>,
    headers: HeaderMap,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<UpdateTaskPayload>,
) -> Response {
    if let Err(code) = MobileHttpContext::verify_csrf(&headers) {
        return json_error(code, "Missing client header");
    }
    if let Err(code) = ctx.verify_session(&headers) {
        return json_error(code, "会话未授权或已失效");
    }

    let origin = extract_client_id(&headers);
    let now = now_ms();
    let dir = (ctx.data_dir)();
    let shard_lock = ctx.shard_lock.clone();
    let tracker = ctx.tracker.clone();
    let task_res = tokio::task::spawn_blocking(move || -> Result<Value, (StatusCode, String)> {
        let _guard = shard_lock.lock().unwrap();
        let mut items = read_shard_array(&dir, "tasks.json")
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
        let Some(entry) = items
            .iter_mut()
            .find(|v| v.get("id").and_then(|x| x.as_str()) == Some(id.as_str()))
        else {
            return Err((StatusCode::NOT_FOUND, "待办不存在".to_string()));
        };
        let Some(map) = entry.as_object_mut() else {
            return Err((
                StatusCode::INTERNAL_SERVER_ERROR,
                "待办数据结构异常".to_string(),
            ));
        };

        let explicit_title = req.title.map(|t| t.trim().to_string());
        if let Some(attachments) = req.attachments {
            map.insert("attachments".into(), json!(attachments));
        }
        let note_updated = if let Some(note) = req.note {
            map.insert("note".into(), json!(note));
            true
        } else {
            false
        };

        let cur_note = map
            .get("note")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let cur_atts = map
            .get("attachments")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        if let Some(t) = explicit_title {
            if !t.is_empty() {
                map.insert("title".into(), json!(t));
            } else {
                let derived = derive_task_title_from_body(&cur_note);
                if derived.is_empty() && cur_atts.is_empty() {
                    return Err((StatusCode::BAD_REQUEST, "待办内容不能为空".to_string()));
                }
                map.insert("title".into(), json!(derived));
            }
        } else if note_updated {
            let derived = derive_task_title_from_body(&cur_note);
            if derived.is_empty() && cur_atts.is_empty() {
                return Err((StatusCode::BAD_REQUEST, "待办内容不能为空".to_string()));
            }
            map.insert("title".into(), json!(derived));
        }
        if let Some(prio) = req.prio {
            map.insert("prio".into(), json!(valid_prio(prio)));
        }
        if let Some(project_id) = req.project_id {
            map.insert("projectId".into(), json!(project_id.trim()));
        }
        if let Some(due) = req.due {
            map.insert("due".into(), json!(due.trim()));
        }
        if let Some(start_date) = req.start_date {
            let trimmed = start_date.trim().to_string();
            if trimmed.is_empty() {
                map.remove("startDate");
            } else {
                map.insert("startDate".into(), json!(trimmed));
            }
        }
        // Keep startDate <= due invariant
        let cur_start = map
            .get("startDate")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let cur_due = map
            .get("due")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if !cur_start.is_empty() && !cur_due.is_empty() && cur_start > cur_due {
            map.insert("due".into(), json!(cur_start));
        } else if !cur_start.is_empty() && cur_due.is_empty() {
            map.insert("due".into(), json!(cur_start));
            map.remove("startDate");
        }

        if let Some(st) = req.start_time {
            let trimmed = st.trim().to_string();
            if trimmed.is_empty() {
                map.remove("startTime");
            } else {
                map.insert("startTime".into(), json!(trimmed));
            }
        }
        if let Some(et) = req.end_time {
            let trimmed = et.trim().to_string();
            if trimmed.is_empty() {
                map.remove("endTime");
            } else {
                map.insert("endTime".into(), json!(trimmed));
            }
        }
        // 统一校验合并后的时间段合法性：两者均非空时要求合法 `HH:MM` 且结束时间晚于开始时间
        let final_st = map.get("startTime").and_then(|v| v.as_str());
        let final_et = map.get("endTime").and_then(|v| v.as_str());
        if let Err(msg) = validate_time_range(final_st, final_et) {
            return Err((StatusCode::BAD_REQUEST, msg.to_string()));
        }

        // Maintain strict status <-> done synchronization
        let prev_done = map.get("done").and_then(|v| v.as_bool()).unwrap_or(false);
        let prev_done_at = map.get("doneAt").and_then(|v| v.as_u64());
        let prev_status = map
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or(if prev_done { "done" } else { "todo" })
            .to_string();

        if let Some(raw_status) = req.status {
            if let Some(next_status) = valid_status(&raw_status) {
                map.insert("status".into(), json!(next_status));
                if next_status == "done" {
                    map.insert("done".into(), json!(true));
                    map.insert("doneAt".into(), json!(prev_done_at.unwrap_or(now)));
                } else {
                    map.insert("done".into(), json!(false));
                    map.insert("doneAt".into(), Value::Null);
                }
            }
        } else if let Some(next_done) = req.done {
            map.insert("done".into(), json!(next_done));
            if next_done {
                map.insert("status".into(), json!("done"));
                map.insert("doneAt".into(), json!(prev_done_at.unwrap_or(now)));
            } else {
                if prev_status == "done" {
                    map.insert("status".into(), json!("todo"));
                }
                map.insert("doneAt".into(), Value::Null);
            }
        }

        map.insert("updatedAt".into(), json!(now));
        let cloned = entry.clone();
        write_shard_array(&dir, "tasks.json", &items, &tracker)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
        Ok(cloned)
    })
    .await;

    let updated = match task_res {
        Ok(Ok(v)) => v,
        Ok(Err((code, msg))) => return json_error(code, msg),
        Err(e) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, format!("更新待办失败: {e}")),
    };

    (ctx.on_shard_update)(MobileShardUpdateEvent {
        shard: "tasks".to_string(),
        items: vec![updated.clone()],
    });
    ctx.broadcast_sse_with_origin("tasks", origin.as_deref());
    Json(updated).into_response()
}

async fn api_delete_task(
    State(ctx): State<Arc<MobileHttpContext>>,
    headers: HeaderMap,
    AxumPath(id): AxumPath<String>,
) -> Response {
    if let Err(code) = MobileHttpContext::verify_csrf(&headers) {
        return json_error(code, "Missing client header");
    }
    if let Err(code) = ctx.verify_session(&headers) {
        return json_error(code, "会话未授权或已失效");
    }

    let origin = extract_client_id(&headers);
    let now = now_ms();
    let dir = (ctx.data_dir)();
    let shard_lock = ctx.shard_lock.clone();
    let tracker = ctx.tracker.clone();
    let del_res = tokio::task::spawn_blocking(move || -> Result<Value, (StatusCode, String)> {
        let _guard = shard_lock.lock().unwrap();
        let mut items = read_shard_array(&dir, "tasks.json")
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
        let Some(entry) = items
            .iter_mut()
            .find(|v| v.get("id").and_then(|x| x.as_str()) == Some(id.as_str()))
        else {
            return Err((StatusCode::NOT_FOUND, "待办不存在".to_string()));
        };
        if let Some(map) = entry.as_object_mut() {
            map.insert("deletedAt".into(), json!(now));
            map.insert("updatedAt".into(), json!(now));
        }
        let cloned = entry.clone();
        write_shard_array(&dir, "tasks.json", &items, &tracker)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
        Ok(cloned)
    })
    .await;

    let deleted = match del_res {
        Ok(Ok(v)) => v,
        Ok(Err((code, msg))) => return json_error(code, msg),
        Err(e) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, format!("删除待办失败: {e}")),
    };

    (ctx.on_shard_update)(MobileShardUpdateEvent {
        shard: "tasks".to_string(),
        items: vec![deleted.clone()],
    });
    ctx.broadcast_sse_with_origin("tasks", origin.as_deref());
    Json(deleted).into_response()
}

// --- Projects CRUD ---

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateProjectPayload {
    id: Option<String>,
    name: String,
    color: Option<String>,
}

async fn api_create_project(
    State(ctx): State<Arc<MobileHttpContext>>,
    headers: HeaderMap,
    Json(req): Json<CreateProjectPayload>,
) -> Response {
    if let Err(code) = MobileHttpContext::verify_csrf(&headers) {
        return json_error(code, "Missing client header");
    }
    if let Err(code) = ctx.verify_session(&headers) {
        return json_error(code, "会话未授权或已失效");
    }
    let name = req.name.trim().to_string();
    if name.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "项目名称不能为空");
    }
    let color = req
        .color
        .as_deref()
        .filter(|c| ALLOWED_PROJECT_COLORS.contains(c))
        .unwrap_or("blue")
        .to_string();

    let now = now_ms();
    let id = clean_opt_str(req.id).unwrap_or_else(|| format!("p-{}", generate_random_hex(8)));
    let item = json!({
        "id": id,
        "name": name,
        "color": color,
        "createdAt": now,
        "updatedAt": now,
    });

    let origin = extract_client_id(&headers);
    let dir = (ctx.data_dir)();
    let shard_lock = ctx.shard_lock.clone();
    let tracker = ctx.tracker.clone();
    let item_for_disk = item.clone();
    let write_res = tokio::task::spawn_blocking(move || -> Result<(), String> {
        let _guard = shard_lock.lock().unwrap();
        let mut items = read_shard_array(&dir, "projects.json")?;
        items.push(item_for_disk);
        write_shard_array(&dir, "projects.json", &items, &tracker)
    })
    .await;
    match write_res {
        Ok(Ok(())) => {}
        Ok(Err(e)) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(e) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, format!("创建项目失败: {e}")),
    }

    (ctx.on_shard_update)(MobileShardUpdateEvent {
        shard: "projects".to_string(),
        items: vec![item.clone()],
    });
    ctx.broadcast_sse_with_origin("projects", origin.as_deref());
    (StatusCode::CREATED, Json(item)).into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateProjectPayload {
    name: Option<String>,
    color: Option<String>,
}

async fn api_update_project(
    State(ctx): State<Arc<MobileHttpContext>>,
    headers: HeaderMap,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<UpdateProjectPayload>,
) -> Response {
    if let Err(code) = MobileHttpContext::verify_csrf(&headers) {
        return json_error(code, "Missing client header");
    }
    if let Err(code) = ctx.verify_session(&headers) {
        return json_error(code, "会话未授权或已失效");
    }

    let origin = extract_client_id(&headers);
    let now = now_ms();
    let dir = (ctx.data_dir)();
    let shard_lock = ctx.shard_lock.clone();
    let tracker = ctx.tracker.clone();
    let upd_res = tokio::task::spawn_blocking(move || -> Result<Value, (StatusCode, String)> {
        let _guard = shard_lock.lock().unwrap();
        let mut items = read_shard_array(&dir, "projects.json")
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
        let Some(entry) = items
            .iter_mut()
            .find(|v| v.get("id").and_then(|x| x.as_str()) == Some(id.as_str()))
        else {
            return Err((StatusCode::NOT_FOUND, "项目不存在".to_string()));
        };
        if let Some(map) = entry.as_object_mut() {
            if let Some(name) = req.name {
                let trimmed = name.trim().to_string();
                if trimmed.is_empty() {
                    return Err((StatusCode::BAD_REQUEST, "项目名称不能为空".to_string()));
                }
                map.insert("name".into(), json!(trimmed));
            }
            if let Some(color) = req.color {
                if ALLOWED_PROJECT_COLORS.contains(&color.as_str()) {
                    map.insert("color".into(), json!(color));
                }
            }
            map.insert("updatedAt".into(), json!(now));
        }
        let cloned = entry.clone();
        write_shard_array(&dir, "projects.json", &items, &tracker)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
        Ok(cloned)
    })
    .await;

    let updated = match upd_res {
        Ok(Ok(v)) => v,
        Ok(Err((code, msg))) => return json_error(code, msg),
        Err(e) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, format!("更新项目失败: {e}")),
    };

    (ctx.on_shard_update)(MobileShardUpdateEvent {
        shard: "projects".to_string(),
        items: vec![updated.clone()],
    });
    ctx.broadcast_sse_with_origin("projects", origin.as_deref());
    Json(updated).into_response()
}

async fn api_delete_project(
    State(ctx): State<Arc<MobileHttpContext>>,
    headers: HeaderMap,
    AxumPath(id): AxumPath<String>,
) -> Response {
    if let Err(code) = MobileHttpContext::verify_csrf(&headers) {
        return json_error(code, "Missing client header");
    }
    if let Err(code) = ctx.verify_session(&headers) {
        return json_error(code, "会话未授权或已失效");
    }

    let origin = extract_client_id(&headers);
    let now = now_ms();
    let dir = (ctx.data_dir)();
    let shard_lock = ctx.shard_lock.clone();
    let tracker = ctx.tracker.clone();
    let del_res = tokio::task::spawn_blocking(
        move || -> Result<(Value, Vec<Value>), (StatusCode, String)> {
            let _guard = shard_lock.lock().unwrap();
            let mut projects = read_shard_array(&dir, "projects.json")
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
            let Some(entry) = projects
                .iter_mut()
                .find(|v| v.get("id").and_then(|x| x.as_str()) == Some(id.as_str()))
            else {
                return Err((StatusCode::NOT_FOUND, "项目不存在".to_string()));
            };
            if let Some(map) = entry.as_object_mut() {
                map.insert("deletedAt".into(), json!(now));
                map.insert("updatedAt".into(), json!(now));
            }
            let deleted_proj = entry.clone();
            write_shard_array(&dir, "projects.json", &projects, &tracker)
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;

            // Clear projectId on all active tasks belonging to this project
            let mut tasks = read_shard_array(&dir, "tasks.json")
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
            let mut changed_tasks = Vec::new();
            for t in tasks.iter_mut() {
                let is_active = t.get("deletedAt").map(|v| v.is_null()).unwrap_or(true);
                let belongs = t.get("projectId").and_then(|v| v.as_str()) == Some(id.as_str());
                if is_active && belongs {
                    if let Some(map) = t.as_object_mut() {
                        map.insert("projectId".into(), json!(""));
                        map.insert("updatedAt".into(), json!(now));
                        changed_tasks.push(t.clone());
                    }
                }
            }
            if !changed_tasks.is_empty() {
                write_shard_array(&dir, "tasks.json", &tasks, &tracker)
                    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
            }
            Ok((deleted_proj, changed_tasks))
        },
    )
    .await;

    let (deleted_proj, affected_tasks) = match del_res {
        Ok(Ok(v)) => v,
        Ok(Err((code, msg))) => return json_error(code, msg),
        Err(e) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, format!("删除项目失败: {e}")),
    };

    (ctx.on_shard_update)(MobileShardUpdateEvent {
        shard: "projects".to_string(),
        items: vec![deleted_proj.clone()],
    });
    if !affected_tasks.is_empty() {
        (ctx.on_shard_update)(MobileShardUpdateEvent {
            shard: "tasks".to_string(),
            items: affected_tasks,
        });
        ctx.broadcast_sse_with_origin("tasks", origin.as_deref());
    }
    ctx.broadcast_sse_with_origin("projects", origin.as_deref());
    Json(deleted_proj).into_response()
}

// --- Notes CRUD ---

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateNotePayload {
    id: Option<String>,
    text: String,
    tags: Option<Vec<String>>,
    attachments: Option<Vec<Value>>,
}

async fn api_create_note(
    State(ctx): State<Arc<MobileHttpContext>>,
    headers: HeaderMap,
    Json(req): Json<CreateNotePayload>,
) -> Response {
    if let Err(code) = MobileHttpContext::verify_csrf(&headers) {
        return json_error(code, "Missing client header");
    }
    if let Err(code) = ctx.verify_session(&headers) {
        return json_error(code, "会话未授权或已失效");
    }
    let atts = req.attachments.unwrap_or_default();
    if req.text.trim().is_empty() && atts.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "灵感内容不能为空");
    }

    let now = now_ms();
    let id = clean_opt_str(req.id).unwrap_or_else(|| format!("n-{}", generate_random_hex(8)));
    let tags = normalize_tags(req.tags.unwrap_or_default());
    let item = json!({
        "id": id,
        "text": req.text,
        "tags": tags,
        "attachments": atts,
        "createdAt": now,
        "updatedAt": now,
    });

    let origin = extract_client_id(&headers);
    let dir = (ctx.data_dir)();
    let shard_lock = ctx.shard_lock.clone();
    let tracker = ctx.tracker.clone();
    let item_for_disk = item.clone();
    let write_res = tokio::task::spawn_blocking(move || -> Result<(), String> {
        let _guard = shard_lock.lock().unwrap();
        let mut items = read_shard_array(&dir, "notes.json")?;
        items.insert(0, item_for_disk);
        write_shard_array(&dir, "notes.json", &items, &tracker)
    })
    .await;
    match write_res {
        Ok(Ok(())) => {}
        Ok(Err(e)) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(e) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, format!("创建灵感失败: {e}")),
    }

    (ctx.on_shard_update)(MobileShardUpdateEvent {
        shard: "notes".to_string(),
        items: vec![item.clone()],
    });
    ctx.broadcast_sse_with_origin("notes", origin.as_deref());
    (StatusCode::CREATED, Json(item)).into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateNotePayload {
    text: Option<String>,
    tags: Option<Vec<String>>,
    attachments: Option<Vec<Value>>,
}

async fn api_update_note(
    State(ctx): State<Arc<MobileHttpContext>>,
    headers: HeaderMap,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<UpdateNotePayload>,
) -> Response {
    if let Err(code) = MobileHttpContext::verify_csrf(&headers) {
        return json_error(code, "Missing client header");
    }
    if let Err(code) = ctx.verify_session(&headers) {
        return json_error(code, "会话未授权或已失效");
    }

    let origin = extract_client_id(&headers);
    let now = now_ms();
    let dir = (ctx.data_dir)();
    let shard_lock = ctx.shard_lock.clone();
    let tracker = ctx.tracker.clone();
    let upd_res = tokio::task::spawn_blocking(move || -> Result<Value, (StatusCode, String)> {
        let _guard = shard_lock.lock().unwrap();
        let mut items = read_shard_array(&dir, "notes.json")
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
        let Some(entry) = items
            .iter_mut()
            .find(|v| v.get("id").and_then(|x| x.as_str()) == Some(id.as_str()))
        else {
            return Err((StatusCode::NOT_FOUND, "灵感不存在".to_string()));
        };
        if let Some(map) = entry.as_object_mut() {
            if let Some(text) = req.text {
                map.insert("text".into(), json!(text));
            }
            if let Some(tags) = req.tags {
                map.insert("tags".into(), json!(normalize_tags(tags)));
            }
            if let Some(atts) = req.attachments {
                map.insert("attachments".into(), json!(atts));
            }
            map.insert("updatedAt".into(), json!(now));
        }
        let cloned = entry.clone();
        write_shard_array(&dir, "notes.json", &items, &tracker)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
        Ok(cloned)
    })
    .await;

    let updated = match upd_res {
        Ok(Ok(v)) => v,
        Ok(Err((code, msg))) => return json_error(code, msg),
        Err(e) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, format!("更新灵感失败: {e}")),
    };

    (ctx.on_shard_update)(MobileShardUpdateEvent {
        shard: "notes".to_string(),
        items: vec![updated.clone()],
    });
    ctx.broadcast_sse_with_origin("notes", origin.as_deref());
    Json(updated).into_response()
}

async fn api_delete_note(
    State(ctx): State<Arc<MobileHttpContext>>,
    headers: HeaderMap,
    AxumPath(id): AxumPath<String>,
) -> Response {
    if let Err(code) = MobileHttpContext::verify_csrf(&headers) {
        return json_error(code, "Missing client header");
    }
    if let Err(code) = ctx.verify_session(&headers) {
        return json_error(code, "会话未授权或已失效");
    }

    let origin = extract_client_id(&headers);
    let now = now_ms();
    let dir = (ctx.data_dir)();
    let shard_lock = ctx.shard_lock.clone();
    let tracker = ctx.tracker.clone();
    let del_res = tokio::task::spawn_blocking(move || -> Result<Value, (StatusCode, String)> {
        let _guard = shard_lock.lock().unwrap();
        let mut items = read_shard_array(&dir, "notes.json")
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
        let Some(entry) = items
            .iter_mut()
            .find(|v| v.get("id").and_then(|x| x.as_str()) == Some(id.as_str()))
        else {
            return Err((StatusCode::NOT_FOUND, "灵感不存在".to_string()));
        };
        if let Some(map) = entry.as_object_mut() {
            map.insert("deletedAt".into(), json!(now));
            map.insert("updatedAt".into(), json!(now));
        }
        let cloned = entry.clone();
        write_shard_array(&dir, "notes.json", &items, &tracker)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
        Ok(cloned)
    })
    .await;

    let deleted = match del_res {
        Ok(Ok(v)) => v,
        Ok(Err((code, msg))) => return json_error(code, msg),
        Err(e) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, format!("删除灵感失败: {e}")),
    };

    (ctx.on_shard_update)(MobileShardUpdateEvent {
        shard: "notes".to_string(),
        items: vec![deleted.clone()],
    });
    ctx.broadcast_sse_with_origin("notes", origin.as_deref());
    Json(deleted).into_response()
}

// --- Knowledge Base Docs ---

async fn api_docs_tree(State(ctx): State<Arc<MobileHttpContext>>, headers: HeaderMap) -> Response {
    if let Err(code) = ctx.verify_session(&headers) {
        return json_error(code, "会话未授权或已失效");
    }
    let dir = (ctx.data_dir)();
    match tokio::task::spawn_blocking(move || list_docs_tree(&dir)).await {
        Ok(Ok(tree)) => Json(tree).into_response(),
        Ok(Err(e)) => json_error(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(e) => json_error(StatusCode::INTERNAL_SERVER_ERROR, format!("读取目录树失败: {e}")),
    }
}

#[derive(Deserialize)]
struct SearchQuery {
    q: Option<String>,
}

async fn api_docs_search(
    State(ctx): State<Arc<MobileHttpContext>>,
    headers: HeaderMap,
    Query(query): Query<SearchQuery>,
) -> Response {
    if let Err(code) = ctx.verify_session(&headers) {
        return json_error(code, "会话未授权或已失效");
    }
    let q = query.q.unwrap_or_default();
    let dir = (ctx.data_dir)();
    match tokio::task::spawn_blocking(move || search_docs(&dir, &q, 30)).await {
        Ok(Ok(hits)) => Json(hits).into_response(),
        Ok(Err(e)) => json_error(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(e) => json_error(StatusCode::INTERNAL_SERVER_ERROR, format!("检索知识库失败: {e}")),
    }
}

#[derive(Deserialize)]
struct PathQuery {
    path: String,
}

async fn api_docs_read(
    State(ctx): State<Arc<MobileHttpContext>>,
    headers: HeaderMap,
    Query(query): Query<PathQuery>,
) -> Response {
    if let Err(code) = ctx.verify_session(&headers) {
        return json_error(code, "会话未授权或已失效");
    }
    let dir = (ctx.data_dir)();
    let path = query.path;
    match tokio::task::spawn_blocking(move || read_doc_file(&dir, &path)).await {
        Ok(Ok(doc)) => Json(doc).into_response(),
        Ok(Err(e)) => {
            if e.contains("非法") || e.contains("相对路径") || e.contains(".md") {
                json_error(StatusCode::BAD_REQUEST, e)
            } else {
                json_error(StatusCode::NOT_FOUND, e)
            }
        }
        Err(e) => json_error(StatusCode::INTERNAL_SERVER_ERROR, format!("读取文档失败: {e}")),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WriteDocPayload {
    rel_path: String,
    content: String,
    expected_updated_at: Option<u64>,
    #[serde(default)]
    force: bool,
    /// 为 true 时仅允许新建文档，若目标文件已存在则返回 409 冲突阻止覆盖
    #[serde(default)]
    create_only: bool,
}

enum DocWriteError {
    AlreadyExists,
    Conflict(DocFileContent),
    BadRequest(String),
}

async fn api_docs_write(
    State(ctx): State<Arc<MobileHttpContext>>,
    headers: HeaderMap,
    Json(req): Json<WriteDocPayload>,
) -> Response {
    if let Err(code) = MobileHttpContext::verify_csrf(&headers) {
        return json_error(code, "Missing client header");
    }
    if let Err(code) = ctx.verify_session(&headers) {
        return json_error(code, "会话未授权或已失效");
    }

    let origin = extract_client_id(&headers);
    let dir = (ctx.data_dir)();
    let cache_root = ctx.thumb_cache_dir.parent().map(|p| p.to_path_buf());
    let shard_lock = ctx.shard_lock.clone();
    let tracker = ctx.tracker.clone();
    let write_res = tokio::task::spawn_blocking(move || -> Result<DocFileContent, DocWriteError> {
        let saved = {
            let _guard = shard_lock.lock().unwrap();
            if req.create_only {
                match resolve_doc_path(&dir, &req.rel_path) {
                    Ok((_, full_path)) if full_path.exists() => {
                        return Err(DocWriteError::AlreadyExists);
                    }
                    Err(e) => return Err(DocWriteError::BadRequest(e)),
                    _ => {}
                }
            }
            if !req.force {
                if let Some(expected) = req.expected_updated_at {
                    if let Ok(disk_doc) = read_doc_file(&dir, &req.rel_path) {
                        if disk_doc.updated_at > expected {
                            return Err(DocWriteError::Conflict(disk_doc));
                        }
                    }
                }
            }
            write_doc_file(&dir, &req.rel_path, &req.content, &tracker)
                .map_err(DocWriteError::BadRequest)?
        };
        // 释放全局 shard_lock 后再落盘单篇历史快照与缓存淘汰扫描，并归一化换行符确保跨端内容哈希一致
        if let Some(cache_dir) = cache_root.as_deref() {
            let normalized = saved.content.replace("\r\n", "\n").replace('\r', "\n");
            record_doc_history_snapshot(cache_dir, &dir, &saved.rel_path, &normalized);
        }
        Ok(saved)
    })
    .await;

    let saved = match write_res {
        Ok(Ok(doc)) => doc,
        Ok(Err(DocWriteError::AlreadyExists)) => {
            return (
                StatusCode::CONFLICT,
                Json(json!({
                    "error": "doc_already_exists",
                    "message": "同名文档已存在，请更换名称"
                })),
            )
                .into_response();
        }
        Ok(Err(DocWriteError::Conflict(disk_doc))) => {
            return (
                StatusCode::CONFLICT,
                Json(json!({
                    "error": "conflict",
                    "message": "桌面端已修改此文档，请选择加载最新版本或强制覆盖",
                    "disk": disk_doc
                })),
            )
                .into_response();
        }
        Ok(Err(DocWriteError::BadRequest(e))) => return json_error(StatusCode::BAD_REQUEST, e),
        Err(e) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, format!("保存文档失败: {e}")),
    };

    (ctx.on_docs_update)();
    ctx.broadcast_sse_with_origin("docs", origin.as_deref());
    Json(saved).into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateFolderPayload {
    rel_path: String,
}

async fn api_docs_create_folder(
    State(ctx): State<Arc<MobileHttpContext>>,
    headers: HeaderMap,
    Json(req): Json<CreateFolderPayload>,
) -> Response {
    if let Err(code) = MobileHttpContext::verify_csrf(&headers) {
        return json_error(code, "Missing client header");
    }
    if let Err(code) = ctx.verify_session(&headers) {
        return json_error(code, "会话未授权或已失效");
    }
    let origin = extract_client_id(&headers);
    let dir = (ctx.data_dir)();
    let shard_lock = ctx.shard_lock.clone();
    let tracker = ctx.tracker.clone();
    let res = tokio::task::spawn_blocking(move || {
        let _guard = shard_lock.lock().unwrap();
        create_doc_folder(&dir, &req.rel_path, &tracker)
    })
    .await;
    match res {
        Ok(Ok(entry)) => {
            (ctx.on_docs_update)();
            ctx.broadcast_sse_with_origin("docs", origin.as_deref());
            (StatusCode::CREATED, Json(entry)).into_response()
        }
        Ok(Err(e)) => json_error(StatusCode::BAD_REQUEST, e),
        Err(e) => json_error(StatusCode::INTERNAL_SERVER_ERROR, format!("创建文件夹失败: {e}")),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RenameDocPayload {
    old_rel_path: String,
    new_rel_path: String,
}

async fn api_docs_rename(
    State(ctx): State<Arc<MobileHttpContext>>,
    headers: HeaderMap,
    Json(req): Json<RenameDocPayload>,
) -> Response {
    if let Err(code) = MobileHttpContext::verify_csrf(&headers) {
        return json_error(code, "Missing client header");
    }
    if let Err(code) = ctx.verify_session(&headers) {
        return json_error(code, "会话未授权或已失效");
    }
    let origin = extract_client_id(&headers);
    let dir = (ctx.data_dir)();
    let cache_root = ctx.thumb_cache_dir.parent().map(|p| p.to_path_buf());
    let shard_lock = ctx.shard_lock.clone();
    let tracker = ctx.tracker.clone();
    let res = tokio::task::spawn_blocking(move || {
        let (renamed, rewritten_paths) = {
            let _guard = shard_lock.lock().unwrap();
            rename_doc_entry_with_rewrites(&dir, &req.old_rel_path, &req.new_rel_path, &tracker)?
        };
        // 释放全局 shard_lock 后再遍历文档树迁移历史快照，避免阻塞全应用分片写入
        if let Some(cache_dir) = cache_root.as_deref() {
            let moved_docs: Vec<String> = list_docs_tree(&dir)
                .unwrap_or_default()
                .into_iter()
                .filter(|e| !e.is_dir)
                .map(|e| e.rel_path)
                .collect();
            migrate_doc_history_on_rename(cache_dir, &dir, &req.old_rel_path, &renamed, &moved_docs);
        }
        Ok::<(String, Vec<String>), String>((renamed, rewritten_paths))
    })
    .await;
    match res {
        Ok(Ok((new_path, rewritten_paths))) => {
            (ctx.on_docs_update)();
            if !rewritten_paths.is_empty() {
                (ctx.on_docs_links_rewritten)(rewritten_paths);
            }
            ctx.broadcast_sse_with_origin("docs", origin.as_deref());
            Json(json!({ "relPath": new_path })).into_response()
        }
        Ok(Err(e)) => json_error(StatusCode::BAD_REQUEST, e),
        Err(e) => json_error(StatusCode::INTERNAL_SERVER_ERROR, format!("重命名失败: {e}")),
    }
}

async fn api_docs_delete(
    State(ctx): State<Arc<MobileHttpContext>>,
    headers: HeaderMap,
    Query(query): Query<PathQuery>,
) -> Response {
    if let Err(code) = MobileHttpContext::verify_csrf(&headers) {
        return json_error(code, "Missing client header");
    }
    if let Err(code) = ctx.verify_session(&headers) {
        return json_error(code, "会话未授权或已失效");
    }
    let origin = extract_client_id(&headers);
    let dir = (ctx.data_dir)();
    let shard_lock = ctx.shard_lock.clone();
    let tracker = ctx.tracker.clone();
    let path = query.path;
    let res = tokio::task::spawn_blocking(move || {
        let _guard = shard_lock.lock().unwrap();
        delete_doc_entry(&dir, &path, &tracker)
    })
    .await;
    match res {
        Ok(Ok(())) => {
            (ctx.on_docs_update)();
            ctx.broadcast_sse_with_origin("docs", origin.as_deref());
            Json(json!({ "ok": true })).into_response()
        }
        Ok(Err(e)) => json_error(StatusCode::BAD_REQUEST, e),
        Err(e) => json_error(StatusCode::INTERNAL_SERVER_ERROR, format!("删除文档失败: {e}")),
    }
}

// --- Attachments ---

#[derive(Deserialize)]
struct AttachmentReadQuery {
    thumb: Option<String>,
}

/// 移动端缩略图临时文件原子递增序号，防止并发生成同一缩略图时共享临时路径相互踩踏
static MOBILE_THUMB_TMP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

/// 剥离弱 ETag 前缀 `W/` 并裁剪空白，用于宽松协商比对
fn strip_weak_etag_prefix(raw: &str) -> &str {
    let trimmed = raw.trim();
    trimmed.strip_prefix("W/").unwrap_or(trimmed).trim()
}

/// 宽松比对 `If-None-Match` 请求头与目标 ETag（忽略弱标记 `W/` 前缀并支持逗号多值列表）
fn etag_matches(if_none_match: &str, target_etag: &str) -> bool {
    let target_norm = strip_weak_etag_prefix(target_etag);
    if_none_match.split(',').any(|token| {
        let item = token.trim();
        item == "*" || strip_weak_etag_prefix(item) == target_norm
    })
}

/// 生成或命中移动端图片缩略图磁盘缓存（最长边 480px，仅存于 `<app_cache_dir>/mobile-thumbs/`）
fn resolve_or_build_mobile_thumb(
    src_path: &Path,
    thumb_cache_dir: &Path,
    filename: &str,
    src_len: u64,
    src_mtime_ms: u64,
    inferred_mime: &str,
) -> Option<(PathBuf, &'static str)> {
    // 仅对静态可解码光栅图生成缩略图（跳过动图 GIF 与非静态图）
    if !matches!(inferred_mime, "image/png" | "image/jpeg" | "image/webp") {
        return None;
    }

    let mut hasher = Sha256::new();
    hasher.update(format!("{filename}|{src_len}|{src_mtime_ms}|{MOBILE_THUMB_MAX_EDGE}").as_bytes());
    let key = format!("{:x}", hasher.finalize());
    let prefix = &key[..24];
    let jpg_cache = thumb_cache_dir.join(format!("{prefix}.jpg"));
    let png_cache = thumb_cache_dir.join(format!("{prefix}.png"));
    if jpg_cache.is_file() {
        return Some((jpg_cache, "image/jpeg"));
    }
    if png_cache.is_file() {
        return Some((png_cache, "image/png"));
    }

    let raw = fs::read(src_path).ok()?;
    let img = image::load_from_memory(&raw).ok()?;
    let (w, h) = img.dimensions();
    let max_edge = w.max(h);
    if max_edge <= MOBILE_THUMB_MAX_EDGE {
        return None;
    }

    let ratio = MOBILE_THUMB_MAX_EDGE as f64 / max_edge as f64;
    let tw = ((w as f64 * ratio).round() as u32).max(1);
    let th = ((h as f64 * ratio).round() as u32).max(1);
    let resized = img.resize_exact(tw, th, FilterType::Triangle);

    let has_alpha = matches!(
        resized.color(),
        ColorType::Rgba8
            | ColorType::Rgba16
            | ColorType::Rgba32F
            | ColorType::La8
            | ColorType::La16
    ) && resized.to_rgba8().pixels().any(|p| p[3] < 250);

    let _ = fs::create_dir_all(thumb_cache_dir);
    let (dest_path, out_mime, encoded_bytes) = if has_alpha {
        let mut buf = Cursor::new(Vec::new());
        resized.write_to(&mut buf, ImageFormat::Png).ok()?;
        (png_cache, "image/png", buf.into_inner())
    } else {
        let rgb = resized.to_rgb8();
        let mut buf = Vec::new();
        let mut encoder = JpegEncoder::new_with_quality(&mut buf, 82);
        encoder.encode_image(&rgb).ok()?;
        (jpg_cache, "image/jpeg", buf)
    };

    if encoded_bytes.len() as u64 >= src_len {
        return None;
    }

    let seq = MOBILE_THUMB_TMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp_name = format!(
        "{}.tmp-{seq}",
        dest_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("thumb")
    );
    let tmp_path = thumb_cache_dir.join(tmp_name);
    if fs::write(&tmp_path, &encoded_bytes).is_ok() {
        if fs::rename(&tmp_path, &dest_path).is_err() {
            let _ = fs::remove_file(&tmp_path);
        }
        prune_mobile_thumb_cache(thumb_cache_dir);
        if dest_path.is_file() {
            return Some((dest_path, out_mime));
        }
    } else {
        let _ = fs::remove_file(&tmp_path);
    }
    None
}

/// 维持移动端缩略图缓存目录上限（超出 200 个正式缓存文件时按修改时间清理最旧条目，跳过进行中的临时文件）
fn prune_mobile_thumb_cache(thumb_cache_dir: &Path) {
    let Ok(entries) = fs::read_dir(thumb_cache_dir) else {
        return;
    };
    let mut files: Vec<(u64, PathBuf)> = entries
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            if !p.is_file() {
                return None;
            }
            let is_tmp = p
                .file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.contains(".tmp-"))
                .unwrap_or(false);
            if is_tmp {
                return None;
            }
            let mtime = e
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            Some((mtime, p))
        })
        .collect();
    if files.len() <= MOBILE_THUMB_MAX_FILES {
        return;
    }
    files.sort_by_key(|(ts, _)| *ts);
    let remove_count = files.len().saturating_sub(MOBILE_THUMB_MAX_FILES);
    for (_, path) in files.into_iter().take(remove_count) {
        let _ = fs::remove_file(path);
    }
}

/// 构造 64 KB 分块异步流式文件响应体，循环读取至满块或真正文件结束（`Ok(0)`）并对中断重试，彻底杜绝短读截断与缓存淘汰断流
fn stream_file_body(file: fs::File) -> Body {
    let stream = futures_util::stream::unfold(Some(file), |state| async move {
        let mut f = state?;
        let read_res = tokio::task::spawn_blocking(
            move || -> std::io::Result<(Vec<u8>, fs::File, bool)> {
                let mut buf = vec![0u8; ATTACHMENT_STREAM_CHUNK_BYTES];
                let mut filled = 0usize;
                let mut eof = false;
                while filled < ATTACHMENT_STREAM_CHUNK_BYTES {
                    match f.read(&mut buf[filled..]) {
                        Ok(0) => {
                            eof = true;
                            break;
                        }
                        Ok(n) => {
                            filled += n;
                        }
                        Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                        Err(err) => return Err(err),
                    }
                }
                buf.truncate(filled);
                Ok((buf, f, eof))
            },
        )
        .await;

        match read_res {
            Ok(Ok((chunk, f, eof))) if !chunk.is_empty() => {
                let next = if eof { None } else { Some(f) };
                Some((Ok::<Vec<u8>, std::io::Error>(chunk), next))
            }
            Ok(Ok(_)) => None,
            Ok(Err(err)) => Some((Err(err), None)),
            Err(join_err) => Some((
                Err(std::io::Error::new(
                    std::io::ErrorKind::Other,
                    join_err.to_string(),
                )),
                None,
            )),
        }
    });
    Body::from_stream(stream)
}

/// 响应移动端附件读取请求：优先校验会话与弱 ETag 304 协商缓存，支持 `?thumb=1` 缩略图与 64 KB 流式发送并严守安全白名单
async fn api_read_attachment(
    State(ctx): State<Arc<MobileHttpContext>>,
    headers: HeaderMap,
    AxumPath(filename): AxumPath<String>,
    Query(query): Query<AttachmentReadQuery>,
) -> Response {
    if let Err(code) = ctx.verify_session(&headers) {
        return json_error(code, "会话未授权或已失效");
    }
    let want_thumb = matches!(query.thumb.as_deref(), Some("1") | Some("true"));
    let if_none_match = headers
        .get(IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let dir = (ctx.data_dir)();
    let thumb_dir = ctx.thumb_cache_dir.clone();
    let filename_for_meta = filename.clone();

    enum AttachmentResolveOutcome {
        NotModified { etag: String },
        Stream {
            file: fs::File,
            serve_len: u64,
            final_mime: String,
            disposition: String,
            etag: String,
            cache_control: &'static str,
        },
    }

    let resolved = tokio::task::spawn_blocking(
        move || -> Result<AttachmentResolveOutcome, (StatusCode, String)> {
            let rel = format!("attachments/{filename_for_meta}");
            let full = resolve_attachment_path(&dir, &rel)
                .map_err(|e| (StatusCode::BAD_REQUEST, e))?;
            if !full.is_file() {
                return Err((StatusCode::NOT_FOUND, "附件不存在".to_string()));
            }
            let meta = fs::metadata(&full)
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("读取附件元数据失败: {e}")))?;
            let src_len = meta.len();
            let src_mtime_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);

            let ext = full.extension().and_then(|e| e.to_str()).unwrap_or("");
            let inferred_mime = infer_mime_type(ext);
            let is_inline_safe = INLINE_SAFE_ATTACHMENT_MIMES
                .iter()
                .any(|m| inferred_mime.eq_ignore_ascii_case(m));

            // 先基于源文件指纹与请求变体判定 ETag 304，避免 <= 480px 小图每次协商都重复读盘解码
            let variant_tag = if is_inline_safe && want_thumb { "t" } else { "o" };
            let etag = format!("W/\"{src_len}-{src_mtime_ms}-{variant_tag}\"");
            if let Some(ref inm) = if_none_match {
                if etag_matches(inm, &etag) {
                    return Ok(AttachmentResolveOutcome::NotModified { etag });
                }
            }

            let (serve_path, final_mime) = if is_inline_safe && want_thumb {
                if let Some((thumb_path, thumb_mime)) = resolve_or_build_mobile_thumb(
                    &full,
                    &thumb_dir,
                    &filename_for_meta,
                    src_len,
                    src_mtime_ms,
                    &inferred_mime,
                ) {
                    (thumb_path, thumb_mime.to_string())
                } else {
                    (full.clone(), inferred_mime.clone())
                }
            } else if is_inline_safe {
                (full.clone(), inferred_mime.clone())
            } else {
                (full.clone(), "application/octet-stream".to_string())
            };

            // 打开最终文件句柄并直接从该句柄取精确字节数；若缩略图刚被并发淘汰则无缝回退打开原文件且不以 `-t` 长期缓存
            let (file, final_mime, final_etag, cache_control) = match fs::File::open(&serve_path) {
                Ok(f) => (f, final_mime, etag, "private, max-age=3600"),
                Err(_) if serve_path != full => {
                    let f = fs::File::open(&full)
                        .map_err(|e| (StatusCode::NOT_FOUND, format!("读取附件失败: {e}")))?;
                    let fallback_mime = if is_inline_safe {
                        inferred_mime
                    } else {
                        "application/octet-stream".to_string()
                    };
                    let orig_etag = format!("W/\"{src_len}-{src_mtime_ms}-o\"");
                    (f, fallback_mime, orig_etag, "no-store")
                }
                Err(e) => {
                    return Err((StatusCode::NOT_FOUND, format!("读取附件失败: {e}")));
                }
            };
            let serve_len = file
                .metadata()
                .map(|m| m.len())
                .unwrap_or(src_len);

            let disposition = if is_inline_safe {
                "inline".to_string()
            } else {
                build_attachment_content_disposition(&filename_for_meta)
            };
            Ok(AttachmentResolveOutcome::Stream {
                file,
                serve_len,
                final_mime,
                disposition,
                etag: final_etag,
                cache_control,
            })
        },
    )
    .await;

    match resolved {
        Ok(Ok(AttachmentResolveOutcome::NotModified { etag })) => Response::builder()
            .status(StatusCode::NOT_MODIFIED)
            .header(ETAG, etag)
            .header(CACHE_CONTROL, "private, max-age=3600")
            .header("content-security-policy", "default-src 'none'; sandbox")
            .header("x-content-type-options", "nosniff")
            .body(Body::empty())
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
        Ok(Ok(AttachmentResolveOutcome::Stream {
            file,
            serve_len,
            final_mime,
            disposition,
            etag,
            cache_control,
        })) => Response::builder()
            .status(StatusCode::OK)
            .header(CONTENT_TYPE, final_mime)
            .header(CONTENT_LENGTH, serve_len.to_string())
            .header(ETAG, etag)
            .header("content-disposition", disposition)
            .header("content-security-policy", "default-src 'none'; sandbox")
            .header(CACHE_CONTROL, cache_control)
            .header("x-content-type-options", "nosniff")
            .body(stream_file_body(file))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
        Ok(Err((code, msg))) => json_error(code, msg),
        Err(e) => json_error(StatusCode::INTERNAL_SERVER_ERROR, format!("读取附件失败: {e}")),
    }
}

async fn api_upload_attachment(
    State(ctx): State<Arc<MobileHttpContext>>,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> Response {
    if let Err(code) = MobileHttpContext::verify_csrf(&headers) {
        return json_error_code(code, "csrf_missing", "Missing client header");
    }
    if let Err(code) = ctx.verify_session(&headers) {
        return json_error_code(code, "unauthorized", "会话未授权或已失效");
    }

    let mut file_name = String::new();
    let mut mime_type = String::new();
    let mut bytes: Vec<u8> = Vec::new();

    while let Ok(Some(field)) = multipart.next_field().await {
        if field.name() != Some("file") {
            continue;
        }
        file_name = field.file_name().unwrap_or("photo").to_string();
        mime_type = field.content_type().unwrap_or("").to_string();
        match field.bytes().await {
            Ok(data) => {
                if data.len() > MAX_IMAGE_UPLOAD_BYTES {
                    return json_error_code(
                        StatusCode::PAYLOAD_TOO_LARGE,
                        "upload_too_large",
                        "单张图片大小不能超过 15 MB",
                    );
                }
                bytes = data.to_vec();
            }
            Err(e) => {
                return json_error(StatusCode::BAD_REQUEST, format!("上传读取失败: {e}"));
            }
        }
        break;
    }

    if bytes.is_empty() {
        return json_error_code(
            StatusCode::BAD_REQUEST,
            "upload_empty",
            "未收到有效的图片文件",
        );
    }

    let ext = Path::new(&file_name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let mime_lower = mime_type.to_lowercase();

    // 显式阻断 SVG 脚本向量，禁止其伪装或降级为 `.jpg` 落盘
    if ext == "svg" || mime_lower.contains("svg") {
        return json_error_code(
            StatusCode::BAD_REQUEST,
            "upload_svg_blocked",
            "出于安全限制，移动端不支持上传 SVG 矢量图",
        );
    }

    let mime_ext = if mime_lower == "image/png" {
        Some("png")
    } else if mime_lower == "image/jpeg" || mime_lower == "image/jpg" {
        Some("jpg")
    } else if mime_lower == "image/webp" {
        Some("webp")
    } else if mime_lower == "image/gif" {
        Some("gif")
    } else if mime_lower == "image/heic" {
        Some("heic")
    } else if mime_lower == "image/heif" {
        Some("heif")
    } else if mime_lower == "image/avif" {
        Some("avif")
    } else if mime_lower == "image/bmp" || mime_lower == "image/x-ms-bmp" {
        Some("bmp")
    } else {
        None
    };

    if !ALLOWED_IMAGE_EXTS.contains(&ext.as_str()) && mime_ext.is_none() {
        return json_error_code(
            StatusCode::BAD_REQUEST,
            "upload_unsupported_type",
            "移动端仅支持上传常见位图（PNG / JPG / WEBP / GIF / HEIC / HEIF / AVIF / BMP）",
        );
    }

    let final_name = if ALLOWED_IMAGE_EXTS.contains(&ext.as_str()) {
        file_name
    } else if let Some(inferred_ext) = mime_ext {
        format!("photo.{inferred_ext}")
    } else {
        "photo.jpg".to_string()
    };

    let dir = (ctx.data_dir)();
    let stored = match tokio::task::spawn_blocking(move || {
        save_attachment_bytes(&dir, &final_name, &mime_type, &bytes)
    })
    .await
    {
        Ok(Ok(meta)) => meta,
        Ok(Err(e)) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(e) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, format!("保存附件失败: {e}")),
    };

    (
        StatusCode::CREATED,
        Json(json!({
            "id": stored.id,
            "kind": "image",
            "name": stored.name,
            "relPath": stored.rel_path,
            "mimeType": stored.mime_type,
            "size": stored.size,
            "createdAt": now_ms(),
        })),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::to_bytes;
    use axum::http::Request;
    use tempfile::TempDir;
    use tower::ServiceExt;

    fn make_test_context(tmp: &TempDir) -> (Arc<MobileHttpContext>, String) {
        let dir = tmp.path().to_path_buf();
        let token = "test-one-time-pair-token-abcdef123456".to_string();
        let (sse_tx, _) = broadcast::channel::<String>(16);
        let (sse_stop_tx, _) = watch::channel::<bool>(false);
        let ctx = Arc::new(MobileHttpContext {
            inner: Mutex::new(ServerInner {
                running: true,
                starting: false,
                port: 21890,
                auto_stop_minutes: 120,
                last_activity_at: Some(now_ms()),
                pairing: Some(PairingTicket {
                    token: token.clone(),
                    expires_at: now_ms() + PAIR_TOKEN_TTL_MS,
                    consumed: false,
                }),
                sessions: HashMap::new(),
                tunnel: None,
                tunnel_status: TunnelStatus::default(),
                shutdown_tx: None,
            }),
            data_dir: Arc::new(move || dir.clone()),
            ui_prefs: Arc::new(|| MobileUiPrefs {
                lang: "zh".into(),
                ui_accent: "brass".into(),
                ui_skin: "nautical".into(),
                theme: "system".into(),
            }),
            tracker: SelfWriteTracker::default(),
            shard_lock: Arc::new(Mutex::new(())),
            asset_loader: Arc::new(|key| {
                if key == "mobile.html" {
                    Some(StaticAsset {
                        bytes: b"<html>mobile</html>".to_vec(),
                        mime: "text/html; charset=utf-8".into(),
                    })
                } else {
                    None
                }
            }),
            on_shard_update: Arc::new(|_| {}),
            on_docs_update: Arc::new(|| {}),
            on_docs_links_rewritten: Arc::new(|_| {}),
            on_status_change: Arc::new(|_| {}),
            sse_tx,
            sse_stop_tx,
            gzip_cache: Mutex::new(HashMap::new()),
            thumb_cache_dir: tmp.path().join("mobile-thumbs"),
        });
        (ctx, token)
    }

    async fn pair_and_get_cookie(router: &Router, token: &str) -> String {
        let req = Request::builder()
            .method("POST")
            .uri("/api/auth/pair")
            .header(CONTENT_TYPE, "application/json")
            .header(USER_AGENT, "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Safari/604.1")
            .body(Body::from(json!({ "token": token }).to_string()))
            .unwrap();
        let resp = router.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let set_cookie = resp
            .headers()
            .get(SET_COOKIE)
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();
        set_cookie.split(';').next().unwrap().to_string()
    }

    #[tokio::test]
    async fn pairing_is_one_time_and_protects_apis_and_csrf() {
        let tmp = TempDir::new().unwrap();
        let (ctx, token) = make_test_context(&tmp);
        let app = build_router(ctx);

        // Unauthenticated bootstrap fails
        let unauth = app
            .clone()
            .oneshot(Request::builder().uri("/api/bootstrap").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

        // First pair succeeds
        let cookie = pair_and_get_cookie(&app, &token).await;

        // Replaying the same one-time token fails
        let replay = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/auth/pair")
                    .header(CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({ "token": token }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(replay.status(), StatusCode::UNAUTHORIZED);

        // Authenticated bootstrap succeeds
        let boot = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/bootstrap")
                    .header(COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(boot.status(), StatusCode::OK);

        // Mutating request without CSRF header fails with 403
        let no_csrf = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tasks")
                    .header(COOKIE, &cookie)
                    .header(CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({ "title": "Blocked" }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(no_csrf.status(), StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn tasks_projects_notes_crud_and_project_delete_clears_task_links() {
        let tmp = TempDir::new().unwrap();
        let (ctx, token) = make_test_context(&tmp);
        let app = build_router(ctx);
        let cookie = pair_and_get_cookie(&app, &token).await;

        // Create project
        let proj_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/projects")
                    .header(COOKIE, &cookie)
                    .header(CSRF_HEADER_NAME, CSRF_HEADER_VALUE)
                    .header(CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({ "name": "Mobile", "color": "teal" }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(proj_resp.status(), StatusCode::CREATED);
        let proj: Value =
            serde_json::from_slice(&to_bytes(proj_resp.into_body(), usize::MAX).await.unwrap())
                .unwrap();
        let proj_id = proj["id"].as_str().unwrap().to_string();

        // Create task linked to project
        let task_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tasks")
                    .header(COOKIE, &cookie)
                    .header(CSRF_HEADER_NAME, CSRF_HEADER_VALUE)
                    .header(CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "title": "Ship v0.9.4",
                            "projectId": proj_id,
                            "prio": 1,
                            "due": "2026-11-30"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(task_resp.status(), StatusCode::CREATED);
        let task: Value =
            serde_json::from_slice(&to_bytes(task_resp.into_body(), usize::MAX).await.unwrap())
                .unwrap();
        let task_id = task["id"].as_str().unwrap().to_string();

        // Mark done -> status becomes "done" and doneAt is populated
        let patch_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PATCH")
                    .uri(format!("/api/tasks/{task_id}"))
                    .header(COOKIE, &cookie)
                    .header(CSRF_HEADER_NAME, CSRF_HEADER_VALUE)
                    .header(CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({ "done": true }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(patch_resp.status(), StatusCode::OK);
        let patched: Value =
            serde_json::from_slice(&to_bytes(patch_resp.into_body(), usize::MAX).await.unwrap())
                .unwrap();
        assert_eq!(patched["status"], "done");
        assert!(patched["doneAt"].is_u64());

        // Delete project -> task's projectId must be cleared
        let del_proj = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("DELETE")
                    .uri(format!("/api/projects/{proj_id}"))
                    .header(COOKIE, &cookie)
                    .header(CSRF_HEADER_NAME, CSRF_HEADER_VALUE)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(del_proj.status(), StatusCode::OK);

        let tasks_on_disk = read_shard_array(tmp.path(), "tasks.json").unwrap();
        assert_eq!(tasks_on_disk[0]["projectId"], "");

        // Create note with normalized tags
        let note_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/notes")
                    .header(COOKIE, &cookie)
                    .header(CSRF_HEADER_NAME, CSRF_HEADER_VALUE)
                    .header(CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({ "text": "灵感内容", "tags": ["#想法", "想法", "产品"] }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(note_resp.status(), StatusCode::CREATED);
        let note: Value =
            serde_json::from_slice(&to_bytes(note_resp.into_body(), usize::MAX).await.unwrap())
                .unwrap();
        assert_eq!(note["tags"], json!(["想法", "产品"]));
    }

    #[tokio::test]
    async fn docs_optimistic_locking_returns_409_and_blocks_traversal() {
        let tmp = TempDir::new().unwrap();
        let (ctx, token) = make_test_context(&tmp);
        let app = build_router(ctx);
        let cookie = pair_and_get_cookie(&app, &token).await;

        // Create doc
        let w1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri("/api/docs/file")
                    .header(COOKIE, &cookie)
                    .header(CSRF_HEADER_NAME, CSRF_HEADER_VALUE)
                    .header(CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({ "relPath": "notes/hello.md", "content": "# V1\n" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(w1.status(), StatusCode::OK);
        let doc1: Value =
            serde_json::from_slice(&to_bytes(w1.into_body(), usize::MAX).await.unwrap()).unwrap();
        let ts1 = doc1["updatedAt"].as_u64().unwrap();

        // Stale expectedUpdatedAt (older than disk) must trigger 409 Conflict
        let w_conflict = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri("/api/docs/file")
                    .header(COOKIE, &cookie)
                    .header(CSRF_HEADER_NAME, CSRF_HEADER_VALUE)
                    .header(CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "relPath": "notes/hello.md",
                            "content": "# Stale\n",
                            "expectedUpdatedAt": ts1.saturating_sub(5000)
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(w_conflict.status(), StatusCode::CONFLICT);

        // Force write bypasses conflict
        let w_force = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri("/api/docs/file")
                    .header(COOKIE, &cookie)
                    .header(CSRF_HEADER_NAME, CSRF_HEADER_VALUE)
                    .header(CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "relPath": "notes/hello.md",
                            "content": "# V2\n",
                            "expectedUpdatedAt": 1,
                            "force": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(w_force.status(), StatusCode::OK);

        // Traversal must be rejected
        let bad = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/docs/file?path=../tasks.json")
                    .header(COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn rescanning_from_same_phone_merges_existing_session() {
        let tmp = TempDir::new().unwrap();
        let (ctx, token1) = make_test_context(&tmp);
        let app = build_router(ctx.clone());

        // First scan from Android Chrome
        let req1 = Request::builder()
            .method("POST")
            .uri("/api/auth/pair")
            .header(CONTENT_TYPE, "application/json")
            .header("cf-connecting-ip", "183.251.29.184")
            .header(USER_AGENT, "Mozilla/5.0 (Linux; Android 14; K) Chrome/130.0.0.0 Mobile Safari/537.36")
            .body(Body::from(json!({ "token": token1, "deviceKey": "dev-abc" }).to_string()))
            .unwrap();
        assert_eq!(app.clone().oneshot(req1).await.unwrap().status(), StatusCode::OK);
        assert_eq!(ctx.status_snapshot().sessions.len(), 1);

        // Issue second pairing token and scan again from same phone's Chrome -> still 1 session
        let token2 = "second-pair-token-abcdef1234567890";
        {
            let mut g = ctx.inner.lock().unwrap();
            g.pairing = Some(PairingTicket {
                token: token2.to_string(),
                expires_at: now_ms() + PAIR_TOKEN_TTL_MS,
                consumed: false,
            });
        }
        let req2 = Request::builder()
            .method("POST")
            .uri("/api/auth/pair")
            .header(CONTENT_TYPE, "application/json")
            .header("cf-connecting-ip", "183.251.29.184")
            .header(USER_AGENT, "Mozilla/5.0 (Linux; Android 14; K) Chrome/130.0.0.0 Mobile Safari/537.36")
            .body(Body::from(json!({ "token": token2 }).to_string()))
            .unwrap();
        assert_eq!(app.clone().oneshot(req2).await.unwrap().status(), StatusCode::OK);
        assert_eq!(ctx.status_snapshot().sessions.len(), 1);

        // Issue third token and scan from WeChat on the same phone -> merges into 1 session
        let token3 = "third-pair-token-abcdef1234567890";
        {
            let mut g = ctx.inner.lock().unwrap();
            g.pairing = Some(PairingTicket {
                token: token3.to_string(),
                expires_at: now_ms() + PAIR_TOKEN_TTL_MS,
                consumed: false,
            });
        }
        let req3 = Request::builder()
            .method("POST")
            .uri("/api/auth/pair")
            .header(CONTENT_TYPE, "application/json")
            .header("cf-connecting-ip", "183.251.29.184")
            .header(USER_AGENT, "Mozilla/5.0 MicroMessenger/8.0.50")
            .body(Body::from(json!({ "token": token3 }).to_string()))
            .unwrap();
        assert_eq!(app.clone().oneshot(req3).await.unwrap().status(), StatusCode::OK);
        let st = ctx.status_snapshot();
        assert_eq!(st.sessions.len(), 1);
        assert_eq!(st.sessions[0].device_name, "Mobile · WeChat");

        // A genuinely different device (iPhone on same IP) stays separate -> 2 sessions
        let token4 = "fourth-pair-token-abcdef1234567890";
        {
            let mut g = ctx.inner.lock().unwrap();
            g.pairing = Some(PairingTicket {
                token: token4.to_string(),
                expires_at: now_ms() + PAIR_TOKEN_TTL_MS,
                consumed: false,
            });
        }
        let req4 = Request::builder()
            .method("POST")
            .uri("/api/auth/pair")
            .header(CONTENT_TYPE, "application/json")
            .header("cf-connecting-ip", "183.251.29.184")
            .header(USER_AGENT, "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Safari/604.1")
            .body(Body::from(json!({ "token": token4 }).to_string()))
            .unwrap();
        assert_eq!(app.clone().oneshot(req4).await.unwrap().status(), StatusCode::OK);
        // Note: Mobile · WeChat had os_family="Mobile" (unknown OS), so let's verify iPhone + Android stay separate:
        let token5 = "fifth-pair-token-abcdef1234567890";
        {
            let mut g = ctx.inner.lock().unwrap();
            g.pairing = Some(PairingTicket {
                token: token5.to_string(),
                expires_at: now_ms() + PAIR_TOKEN_TTL_MS,
                consumed: false,
            });
        }
        let req5 = Request::builder()
            .method("POST")
            .uri("/api/auth/pair")
            .header(CONTENT_TYPE, "application/json")
            .header("cf-connecting-ip", "183.251.29.184")
            .header(USER_AGENT, "Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/130.0")
            .body(Body::from(json!({ "token": token5 }).to_string()))
            .unwrap();
        assert_eq!(app.clone().oneshot(req5).await.unwrap().status(), StatusCode::OK);
        assert_eq!(ctx.status_snapshot().sessions.len(), 2);
    }

    #[tokio::test]
    async fn titleless_task_creation_and_note_patch_auto_derive_title() {
        let tmp = TempDir::new().unwrap();
        let (ctx, token) = make_test_context(&tmp);
        let app = build_router(ctx);
        let cookie = pair_and_get_cookie(&app, &token).await;

        // 1. Create task with body only (no title field) -> title auto-derived from first line
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tasks")
                    .header(COOKIE, &cookie)
                    .header(CSRF_HEADER_NAME, CSRF_HEADER_VALUE)
                    .header(CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "note": "- [ ] **跟进发布**\n补充验收细节"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::CREATED);
        let created: Value =
            serde_json::from_slice(&to_bytes(resp.into_body(), usize::MAX).await.unwrap()).unwrap();
        assert_eq!(created["title"], "跟进发布");
        assert_eq!(created["note"], "- [ ] **跟进发布**\n补充验收细节");
        let task_id = created["id"].as_str().unwrap().to_string();

        // 2. Patch note only -> title automatically tracks new first line
        let patch_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PATCH")
                    .uri(format!("/api/tasks/{task_id}"))
                    .header(COOKIE, &cookie)
                    .header(CSRF_HEADER_NAME, CSRF_HEADER_VALUE)
                    .header(CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "note": "## 新首行标题\n第二行补充"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(patch_resp.status(), StatusCode::OK);
        let patched: Value =
            serde_json::from_slice(&to_bytes(patch_resp.into_body(), usize::MAX).await.unwrap())
                .unwrap();
        assert_eq!(patched["title"], "新首行标题");
        assert_eq!(patched["note"], "## 新首行标题\n第二行补充");

        // 3. Attachment-only task without text -> keeps title empty so UI derives display fallback
        let att_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tasks")
                    .header(COOKIE, &cookie)
                    .header(CSRF_HEADER_NAME, CSRF_HEADER_VALUE)
                    .header(CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "note": "",
                            "attachments": [{ "id": "a1", "kind": "file", "name": "方案.pdf", "relPath": "attachments/方案.pdf", "addedAt": 1 }]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(att_resp.status(), StatusCode::CREATED);
        let att_task: Value =
            serde_json::from_slice(&to_bytes(att_resp.into_body(), usize::MAX).await.unwrap())
                .unwrap();
        assert_eq!(att_task["title"], "");

        // 4. Empty task without attachments -> 400 Bad Request
        let empty_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/tasks")
                    .header(COOKIE, &cookie)
                    .header(CSRF_HEADER_NAME, CSRF_HEADER_VALUE)
                    .header(CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({ "note": "   " }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(empty_resp.status(), StatusCode::BAD_REQUEST);
    }
}
