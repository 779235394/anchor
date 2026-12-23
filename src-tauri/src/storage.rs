use chrono::Local;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MAX_SNAPSHOTS: usize = 7;

/// 统一软删除墓碑保留时长（3 天，毫秒），与前端 `TOMBSTONE_TTL_MS` 保持严格一致
const TOMBSTONE_TTL_MS: i64 = 3 * 24 * 60 * 60 * 1000;

/// 进程级临时文件递增序号，防止同进程多线程并发原子写盘相互踩踏临时文件
static TMP_FILE_SEQ: AtomicU64 = AtomicU64::new(1);

/// 进程级附件编号递增序号，防止同毫秒批量写入多张图片或附件时发生 ID 碰撞
static ATT_ID_SEQ: AtomicU64 = AtomicU64::new(1);

/// 获取当前 Unix 毫秒时间戳
fn unix_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

/// 生成进程内唯一的临时文件路径（含 PID 与原子自增序号）
fn next_temp_path(parent: &Path, file_name: &str) -> PathBuf {
    let seq = TMP_FILE_SEQ.fetch_add(1, Ordering::Relaxed);
    parent.join(format!(".{}.{}.{}.tmp", file_name, std::process::id(), seq))
}

fn default_storage_mode() -> String {
    "local".to_string()
}
fn default_theme() -> String {
    "system".to_string()
}
/// 默认系统强调色（v1.5.0 全员统一启用黄铜）
fn default_ui_accent() -> String {
    "brass".to_string()
}
/// 默认全局诗境主题（v1.7.0 原生「海月潮生」）
pub fn default_ui_skin() -> String {
    "nautical".to_string()
}
/// 归一化全局诗境主题标识，过滤未知旧值或非法字符串
pub fn normalize_ui_skin(raw: &str) -> &'static str {
    match raw {
        "nautical" => "nautical",
        "lapis" => "lapis",
        "bamboo" => "bamboo",
        "briefing" => "briefing",
        "column" => "column",
        "academic" => "academic",
        "flexoki" => "flexoki",
        "newsprint" => "newsprint",
        "xuan" => "xuan",
        "frost-night" => "frost-night",
        "pure-print" => "pure-print",
        _ => "nautical",
    }
}
fn default_lang() -> String {
    "zh".to_string()
}
fn default_true() -> bool {
    true
}
fn default_branch() -> String {
    "main".to_string()
}
fn default_git_auth_mode() -> String {
    "system".to_string()
}
pub fn default_quick_capture_shortcut() -> String {
    #[cfg(target_os = "macos")]
    {
        "Alt+Space".to_string()
    }
    #[cfg(not(target_os = "macos"))]
    {
        "Alt+Shift+Space".to_string()
    }
}
fn default_quick_capture_mode() -> String {
    "last".to_string()
}
pub fn default_sticky_shortcut() -> String {
    "Alt+Shift+N".to_string()
}
pub fn default_clipboard_shortcut() -> String {
    #[cfg(target_os = "macos")]
    {
        "Alt+V".to_string()
    }
    #[cfg(not(target_os = "macos"))]
    {
        "Alt+Shift+V".to_string()
    }
}
pub fn default_clipboard_retention() -> String {
    "7d".to_string()
}
pub fn default_clipboard_max_size_mb() -> u32 {
    500
}
pub fn default_screenshot_shortcut() -> String {
    "Alt+Shift+A".to_string()
}
fn default_mobile_auto_stop_minutes() -> u32 {
    120
}

/// 默认本地智能体协议（MCP）监听端口
pub fn default_mcp_port() -> u16 {
    39127
}

/// 最近用于智能体沉淀文档的常用目录记录（仅存本机配置，不进 Git）
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct McpRecentDir {
    /// 目标根标识：`"workspace"` 或外部挂载根 `id`
    pub root_id: String,
    /// 相对根目录路径（根目录为空字符串）
    pub rel_dir: String,
    /// 最近使用毫秒时间戳
    pub used_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    #[serde(default = "default_storage_mode")]
    pub storage_mode: String,
    #[serde(default)]
    pub local_data_dir: String,
    #[serde(default)]
    pub git_data_dir: String,
    pub data_dir: String,
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_ui_accent")]
    pub ui_accent: String,
    #[serde(default = "default_ui_skin")]
    pub ui_skin: String,
    #[serde(default = "default_lang")]
    pub lang: String,
    #[serde(default = "default_true")]
    pub close_to_tray: bool,
    #[serde(default = "default_true")]
    pub quick_capture_enabled: bool,
    #[serde(default = "default_quick_capture_shortcut")]
    pub quick_capture_shortcut: String,
    #[serde(default = "default_quick_capture_mode")]
    pub quick_capture_default_mode: String,
    #[serde(default = "default_true")]
    pub sticky_shortcut_enabled: bool,
    #[serde(default = "default_sticky_shortcut")]
    pub sticky_shortcut: String,
    #[serde(default = "default_true")]
    pub clipboard_enabled: bool,
    #[serde(default = "default_clipboard_shortcut")]
    pub clipboard_shortcut: String,
    #[serde(default = "default_clipboard_retention")]
    pub clipboard_retention: String,
    #[serde(default = "default_clipboard_max_size_mb")]
    pub clipboard_max_size_mb: u32,
    #[serde(default)]
    pub clipboard_ignored_apps: Vec<String>,
    #[serde(default = "default_true")]
    pub screenshot_enabled: bool,
    #[serde(default = "default_screenshot_shortcut")]
    pub screenshot_shortcut: String,
    #[serde(default)]
    pub screenshot_translate_target_lang: Option<String>,
    #[serde(default)]
    pub git_remote_url: String,
    #[serde(default = "default_branch")]
    pub git_branch: String,
    #[serde(default = "default_git_auth_mode")]
    pub git_auth_mode: String,
    #[serde(default)]
    pub git_username: String,
    #[serde(default)]
    pub git_token: String,
    #[serde(default)]
    pub git_pull_on_start: bool,
    #[serde(default)]
    pub git_auto_push: bool,
    #[serde(default)]
    pub git_last_sync_at: Option<u64>,
    #[serde(default)]
    pub ignored_update_version: String,
    #[serde(default)]
    pub pinned_docs: Vec<String>,
    #[serde(default)]
    pub docs_sidebar_width: Option<u32>,
    #[serde(default)]
    pub docs_sort_by: Option<String>,
    #[serde(default = "default_mobile_auto_stop_minutes")]
    pub mobile_auto_stop_minutes: u32,
    #[serde(default)]
    pub doc_roots: Vec<crate::doc_roots::DocRootConfig>,
    #[serde(default)]
    pub auto_move_doc_assets_on_rename: bool,
    /// 是否启用本地智能体协议（MCP）服务（默认关闭，强绑定桌面端在线运行）
    #[serde(default)]
    pub mcp_enabled: bool,
    /// 本地智能体协议（MCP）回环监听端口（默认 39127）
    #[serde(default = "default_mcp_port")]
    pub mcp_port: u16,
    /// 本地智能体协议（MCP）私有鉴权令牌（64 位十六进制高熵串，仅存本机 0600 配置）
    #[serde(default)]
    pub mcp_token: String,
    /// 智能体执行删除操作前是否强制二次确认（默认开启；关闭即为一键授权直接删除）
    #[serde(default = "default_true")]
    pub mcp_confirm_delete: bool,
    /// 最近用于智能体沉淀文档的常用目录排行（上限 10 条，列表置顶展示前 3 条）
    #[serde(default)]
    pub mcp_recent_dirs: Vec<McpRecentDir>,
}

pub fn derive_sibling_dir(base: &Path, name: &str) -> PathBuf {
    match base.parent() {
        Some(parent) => parent.join(name),
        None => base.join(name),
    }
}

impl AppConfig {
    pub fn default_with_dir(default_data_dir: PathBuf) -> Self {
        let local_str = default_data_dir.to_string_lossy().to_string();
        let git_str = derive_sibling_dir(&default_data_dir, "Anchor-Git")
            .to_string_lossy()
            .to_string();
        Self {
            storage_mode: "local".to_string(),
            local_data_dir: local_str.clone(),
            git_data_dir: git_str,
            data_dir: local_str,
            theme: "system".to_string(),
            ui_accent: "brass".to_string(),
            ui_skin: default_ui_skin(),
            lang: "zh".to_string(),
            close_to_tray: true,
            quick_capture_enabled: true,
            quick_capture_shortcut: default_quick_capture_shortcut(),
            quick_capture_default_mode: "last".to_string(),
            sticky_shortcut_enabled: true,
            sticky_shortcut: default_sticky_shortcut(),
            clipboard_enabled: true,
            clipboard_shortcut: default_clipboard_shortcut(),
            clipboard_retention: default_clipboard_retention(),
            clipboard_max_size_mb: default_clipboard_max_size_mb(),
            clipboard_ignored_apps: Vec::new(),
            screenshot_enabled: true,
            screenshot_shortcut: default_screenshot_shortcut(),
            screenshot_translate_target_lang: None,
            git_remote_url: String::new(),
            git_branch: "main".to_string(),
            git_auth_mode: "system".to_string(),
            git_username: String::new(),
            git_token: String::new(),
            git_pull_on_start: false,
            git_auto_push: false,
            git_last_sync_at: None,
            ignored_update_version: String::new(),
            pinned_docs: Vec::new(),
            docs_sidebar_width: None,
            docs_sort_by: None,
            mobile_auto_stop_minutes: default_mobile_auto_stop_minutes(),
            doc_roots: Vec::new(),
            auto_move_doc_assets_on_rename: false,
            mcp_enabled: false,
            mcp_port: default_mcp_port(),
            mcp_token: String::new(),
            mcp_confirm_delete: true,
            mcp_recent_dirs: Vec::new(),
        }
    }

    pub fn active_data_dir(&self) -> PathBuf {
        if self.storage_mode == "git" && !self.git_data_dir.trim().is_empty() {
            return PathBuf::from(self.git_data_dir.trim());
        }
        if !self.local_data_dir.trim().is_empty() {
            return PathBuf::from(self.local_data_dir.trim());
        }
        PathBuf::from(self.data_dir.trim())
    }

    /// Migrates legacy single-directory configs to isolated `local_data_dir` & `git_data_dir`
    /// and guarantees `data_dir` always mirrors the active storage mode.
    pub fn normalize_storage_dirs(&mut self, default_local_dir: &Path) -> bool {
        let mut changed = false;
        let default_local_str = default_local_dir.to_string_lossy().to_string();
        let default_git_str = derive_sibling_dir(default_local_dir, "Anchor-Git")
            .to_string_lossy()
            .to_string();

        if self.data_dir.trim().is_empty() {
            self.data_dir = default_local_str.clone();
            changed = true;
        }

        let is_legacy_single_dir =
            self.local_data_dir.trim().is_empty() && self.git_data_dir.trim().is_empty();

        if is_legacy_single_dir {
            let legacy_dir = self.data_dir.trim().to_string();
            let has_git_repo = !self.git_remote_url.trim().is_empty()
                || Path::new(&legacy_dir).join(".git").exists();
            if has_git_repo {
                self.storage_mode = "git".to_string();
                self.git_data_dir = legacy_dir.clone();
                self.local_data_dir = if legacy_dir == default_local_str {
                    derive_sibling_dir(default_local_dir, "Anchor-Local")
                        .to_string_lossy()
                        .to_string()
                } else {
                    default_local_str.clone()
                };
            } else {
                self.storage_mode = "local".to_string();
                self.local_data_dir = legacy_dir.clone();
                self.git_data_dir = if legacy_dir == default_git_str {
                    derive_sibling_dir(default_local_dir, "Anchor-Git-Sync")
                        .to_string_lossy()
                        .to_string()
                } else {
                    default_git_str.clone()
                };
            }
            changed = true;
        } else {
            if self.storage_mode != "local" && self.storage_mode != "git" {
                self.storage_mode = "local".to_string();
                changed = true;
            }
            if self.local_data_dir.trim().is_empty() {
                self.local_data_dir = if self.git_data_dir.trim() == default_local_str {
                    derive_sibling_dir(default_local_dir, "Anchor-Local")
                        .to_string_lossy()
                        .to_string()
                } else {
                    default_local_str.clone()
                };
                changed = true;
            }
            if self.git_data_dir.trim().is_empty() {
                self.git_data_dir = if self.local_data_dir.trim() == default_git_str {
                    derive_sibling_dir(default_local_dir, "Anchor-Git-Sync")
                        .to_string_lossy()
                        .to_string()
                } else {
                    default_git_str.clone()
                };
                changed = true;
            }
            if self.local_data_dir.trim() == self.git_data_dir.trim() {
                if self.storage_mode == "git" {
                    self.local_data_dir = derive_sibling_dir(default_local_dir, "Anchor-Local")
                        .to_string_lossy()
                        .to_string();
                } else {
                    self.git_data_dir = derive_sibling_dir(default_local_dir, "Anchor-Git")
                        .to_string_lossy()
                        .to_string();
                }
                changed = true;
            }
        }

        let normalized_skin = normalize_ui_skin(&self.ui_skin);
        if self.ui_skin != normalized_skin {
            self.ui_skin = normalized_skin.to_string();
            changed = true;
        }

        let synced = self.active_data_dir().to_string_lossy().to_string();
        if self.data_dir != synced {
            self.data_dir = synced;
            changed = true;
        }

        changed
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SwitchStorageModeResult {
    pub config: AppConfig,
    pub workspace: WorkspaceBundle,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrphanCleanupResult {
    pub removed_count: usize,
    pub freed_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceBundle {
    pub meta: Value,
    pub tasks: Value,
    pub projects: Value,
    pub notes: Value,
    #[serde(default)]
    pub stickies: Value,
    pub members: Value,
    pub assignments: Value,
    pub daily: Value,
    pub is_new_workspace: bool,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotInfo {
    pub date_key: String,
    pub file_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveResult {
    pub shard: String,
    pub saved_at: u64,
    /// 本次保存是否首次创建了当日快照目录（为 `false` 时前端无需重复枚举 `.snapshots/`）
    #[serde(default)]
    pub snapshot_created: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredAttachmentMeta {
    pub id: String,
    pub name: String,
    pub rel_path: String,
    pub mime_type: String,
    pub size: u64,
}

#[derive(Debug, Default, Clone)]
pub struct SelfWriteTracker {
    writes: Arc<Mutex<HashMap<PathBuf, Instant>>>,
    /// 快速非空标志：无近期自写时跳过互斥锁与 `canonicalize` 磁盘系统调用，降低高频文件事件开销
    has_recent: Arc<AtomicBool>,
}

impl SelfWriteTracker {
    /// 记录一次本进程主动落盘路径，用于短暂抑制文件监听回环事件
    pub fn record(&self, path: &Path) {
        let canonical = canonical_or_owned(path);
        if let Ok(mut map) = self.writes.lock() {
            let now = Instant::now();
            map.retain(|_, ts| now.duration_since(*ts) < Duration::from_secs(10));
            map.insert(canonical, now);
            self.has_recent.store(!map.is_empty(), Ordering::Release);
        }
    }

    /// 判断目标路径是否命中近期本进程自写（绝大多数无近期自写场景零系统调用快速返回）
    pub fn is_recent_self_write(&self, path: &Path) -> bool {
        if !self.has_recent.load(Ordering::Acquire) {
            return false;
        }
        let now = Instant::now();
        let has_live_entry = if let Ok(mut map) = self.writes.lock() {
            map.retain(|_, ts| now.duration_since(*ts) < Duration::from_millis(1600));
            if map.is_empty() {
                self.has_recent.store(false, Ordering::Release);
                false
            } else {
                true
            }
        } else {
            return false;
        };
        if !has_live_entry {
            return false;
        }
        let canonical = canonical_or_owned(path);
        if let Ok(map) = self.writes.lock() {
            if let Some(ts) = map.get(&canonical) {
                return now.duration_since(*ts) < Duration::from_millis(1600);
            }
        }
        false
    }
}

fn canonical_or_owned(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

fn unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub fn load_app_config(config_path: &Path, default_data_dir: &Path) -> AppConfig {
    if let Ok(raw) = fs::read_to_string(config_path) {
        if let Ok(mut cfg) = serde_json::from_str::<AppConfig>(&raw) {
            if cfg.normalize_storage_dirs(default_data_dir) {
                let _ = save_app_config(config_path, &cfg);
            }
            return cfg;
        }
    }
    let cfg = AppConfig::default_with_dir(default_data_dir.to_path_buf());
    let _ = save_app_config(config_path, &cfg);
    cfg
}

/// 保存应用配置（Unix 平台自动收紧为 `0600` 权限，保护明文 `gitToken` 不被同机其他用户读取）
pub fn save_app_config(config_path: &Path, config: &AppConfig) -> Result<(), String> {
    let serialized = serde_json::to_string_pretty(config)
        .map_err(|e| format!("Failed to serialize app config: {e}"))?;
    atomic_write_text_inner(config_path, &(serialized + "\n"), true)
}

/// Atomically writes UTF-8 LF text via temp file -> sync_all -> rename, with backoff retry
/// for transient cloud-sync file locks (especially OneDrive / Nutstore on Windows).
pub fn atomic_write_text(target: &Path, content: &str) -> Result<(), String> {
    atomic_write_text_inner(target, content, false)
}

/// 原子写入 UTF-8 LF 文本内部实现；当 `owner_only` 为真时在 Unix 下对临时文件与目标文件设置 `0600` 权限
fn atomic_write_text_inner(target: &Path, content: &str, owner_only: bool) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| format!("Invalid target path: {}", target.display()))?;
    fs::create_dir_all(parent)
        .map_err(|e| format!("Failed to create directory {}: {e}", parent.display()))?;

    let normalized = content.replace("\r\n", "\n");
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Invalid filename".to_string())?;
    let tmp_path = next_temp_path(parent, file_name);

    {
        let mut f = File::create(&tmp_path)
            .map_err(|e| format!("Failed to create temp file {}: {e}", tmp_path.display()))?;
        #[cfg(unix)]
        if owner_only {
            use std::os::unix::fs::PermissionsExt;
            let _ = f.set_permissions(fs::Permissions::from_mode(0o600));
        }
        #[cfg(not(unix))]
        let _ = owner_only;
        f.write_all(normalized.as_bytes())
            .map_err(|e| format!("Failed to write temp file {}: {e}", tmp_path.display()))?;
        f.sync_all()
            .map_err(|e| format!("Failed to sync temp file {}: {e}", tmp_path.display()))?;
    }

    let backoffs = [50u64, 150, 300];
    let mut last_err: Option<std::io::Error> = None;

    for attempt in 0..=backoffs.len() {
        match fs::rename(&tmp_path, target) {
            Ok(()) => {
                #[cfg(unix)]
                if owner_only {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = fs::set_permissions(target, fs::Permissions::from_mode(0o600));
                }
                return Ok(());
            }
            Err(e) => {
                last_err = Some(e);
                if attempt < backoffs.len() {
                    thread::sleep(Duration::from_millis(backoffs[attempt]));
                }
            }
        }
    }

    let _ = fs::remove_file(&tmp_path);
    Err(format!(
        "Failed to atomically replace {}: {}",
        target.display(),
        last_err
            .map(|e| e.to_string())
            .unwrap_or_else(|| "unknown error".into())
    ))
}

fn validate_week_key(week: &str) -> bool {
    let bytes = week.as_bytes();
    // Strict `YYYY-Www`, e.g., `2026-W47`
    bytes.len() == 8
        && bytes[0..4].iter().all(|b| b.is_ascii_digit())
        && bytes[4] == b'-'
        && bytes[5] == b'W'
        && bytes[6..8].iter().all(|b| b.is_ascii_digit())
}

fn validate_report_key(key: &str) -> bool {
    let bytes = key.as_bytes();
    // Safe multi-range keys: e.g. `2026-11-25`, `2026-W48`, `2026-11`, `2026`, `2026-11-01_to_2026-11-25`
    if bytes.len() < 4 || bytes.len() > 40 {
        return false;
    }
    if !bytes[0].is_ascii_alphanumeric() {
        return false;
    }
    if key.contains("..") {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || *b == b'-' || *b == b'_')
}

pub fn shard_to_rel_path(shard: &str) -> Result<PathBuf, String> {
    match shard {
        "meta" => Ok(PathBuf::from("meta.json")),
        "tasks" => Ok(PathBuf::from("tasks.json")),
        "projects" => Ok(PathBuf::from("projects.json")),
        "notes" => Ok(PathBuf::from("notes.json")),
        "stickies" => Ok(PathBuf::from("stickies.json")),
        "members" => Ok(PathBuf::from("members.json")),
        "assignments" => Ok(PathBuf::from("assignments.json")),
        other if other.starts_with("daily:") => {
            let week = &other["daily:".len()..];
            if !validate_week_key(week) {
                return Err(format!("Invalid daily week shard key: {shard}"));
            }
            Ok(PathBuf::from("daily").join(format!("{week}.json")))
        }
        _ => Err(format!("Unknown shard key: {shard}")),
    }
}

/// 确保当日快照已存在；仅当本次实际新建了当日快照目录时返回 `Ok(true)`
pub fn ensure_daily_snapshot(data_dir: &Path) -> Result<bool, String> {
    let today_key = Local::now().format("%Y-%m-%d").to_string();
    ensure_daily_snapshot_for_date(data_dir, &today_key)
}

/// 为指定日期确保快照存在；若已存在或工作区为空则返回 `Ok(false)`，实际新建时返回 `Ok(true)`
pub fn ensure_daily_snapshot_for_date(data_dir: &Path, date_key: &str) -> Result<bool, String> {
    let snapshots_root = data_dir.join(".snapshots");
    let snap_dir = snapshots_root.join(date_key);
    if snap_dir.exists() {
        return Ok(false);
    }

    let top_shards = [
        "meta.json",
        "tasks.json",
        "projects.json",
        "notes.json",
        "stickies.json",
        "members.json",
        "assignments.json",
    ];

    let has_any = top_shards.iter().any(|f| data_dir.join(f).exists())
        || data_dir
            .join("daily")
            .read_dir()
            .ok()
            .map(|mut rd| rd.next().is_some())
            .unwrap_or(false);

    if !has_any {
        return Ok(false);
    }

    fs::create_dir_all(&snap_dir)
        .map_err(|e| format!("Failed to create snapshot dir {}: {e}", snap_dir.display()))?;

    for name in &top_shards {
        let src = data_dir.join(name);
        if src.is_file() {
            let _ = fs::copy(&src, snap_dir.join(name));
        }
    }

    let daily_src = data_dir.join("daily");
    if daily_src.is_dir() {
        let daily_dst = snap_dir.join("daily");
        if fs::create_dir_all(&daily_dst).is_ok() {
            if let Ok(entries) = fs::read_dir(&daily_src) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if path.extension().and_then(|e| e.to_str()) == Some("json") {
                        if let Some(fname) = path.file_name() {
                            let _ = fs::copy(&path, daily_dst.join(fname));
                        }
                    }
                }
            }
        }
    }

    prune_old_snapshots(&snapshots_root, MAX_SNAPSHOTS);
    Ok(true)
}

fn is_date_snapshot_name(name: &str) -> bool {
    let b = name.as_bytes();
    b.len() == 10
        && b[0..4].iter().all(|c| c.is_ascii_digit())
        && b[4] == b'-'
        && b[5..7].iter().all(|c| c.is_ascii_digit())
        && b[7] == b'-'
        && b[8..10].iter().all(|c| c.is_ascii_digit())
}

fn prune_old_snapshots(snapshots_root: &Path, keep: usize) {
    let Ok(entries) = fs::read_dir(snapshots_root) else {
        return;
    };
    let mut dated: Vec<(String, PathBuf)> = entries
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            if !p.is_dir() {
                return None;
            }
            let name = p.file_name()?.to_str()?.to_string();
            if is_date_snapshot_name(&name) {
                Some((name, p))
            } else {
                None
            }
        })
        .collect();

    dated.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, stale_path) in dated.into_iter().skip(keep) {
        let _ = fs::remove_dir_all(stale_path);
    }
}

fn find_latest_valid_snapshot_file(data_dir: &Path, rel_path: &Path) -> Option<(String, Value)> {
    let snapshots_root = data_dir.join(".snapshots");
    let entries = fs::read_dir(&snapshots_root).ok()?;
    let mut dirs: Vec<(String, PathBuf)> = entries
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            if !p.is_dir() {
                return None;
            }
            let name = p.file_name()?.to_str()?.to_string();
            Some((name, p))
        })
        .collect();
    dirs.sort_by(|a, b| b.0.cmp(&a.0));

    for (name, dir) in dirs {
        let candidate = dir.join(rel_path);
        if let Ok(raw) = fs::read_to_string(&candidate) {
            if let Ok(parsed) = serde_json::from_str::<Value>(&raw) {
                return Some((name, parsed));
            }
        }
    }
    None
}

fn read_json_with_recovery(
    data_dir: &Path,
    rel_path: &Path,
    default_val: Value,
    warnings: &mut Vec<String>,
) -> (Value, bool) {
    let full_path = data_dir.join(rel_path);
    if !full_path.exists() {
        return (default_val, false);
    }

    match fs::read_to_string(&full_path) {
        Ok(raw) => match serde_json::from_str::<Value>(&raw) {
            Ok(val) => (val, true),
            Err(err) => {
                let bak_name = format!(
                    "{}.corrupted.{}.bak",
                    full_path
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("data.json"),
                    unix_secs()
                );
                let bak_path = full_path.with_file_name(bak_name);
                let _ = fs::rename(&full_path, &bak_path);

                if let Some((snap_name, recovered)) =
                    find_latest_valid_snapshot_file(data_dir, rel_path)
                {
                    if let Ok(pretty) = serde_json::to_string_pretty(&recovered) {
                        let _ = atomic_write_text(&full_path, &(pretty + "\n"));
                    }
                    warnings.push(format!(
                        "{} 格式损坏（已备份为 .corrupted.bak），已自动从快照 {} 恢复。",
                        rel_path.display(),
                        snap_name
                    ));
                    (recovered, true)
                } else {
                    warnings.push(format!(
                        "{} 格式损坏（{}），原文件已保留为 .corrupted.bak。",
                        rel_path.display(),
                        err
                    ));
                    (default_val, true)
                }
            }
        },
        Err(err) => {
            warnings.push(format!("无法读取 {}：{}", rel_path.display(), err));
            (default_val, true)
        }
    }
}

pub fn load_workspace(data_dir: &Path) -> Result<WorkspaceBundle, String> {
    fs::create_dir_all(data_dir)
        .map_err(|e| format!("Failed to prepare data dir {}: {e}", data_dir.display()))?;

    let mut warnings = Vec::new();
    let today = Local::now().format("%Y-%m-%d").to_string();

    let (meta, e_meta) = read_json_with_recovery(
        data_dir,
        Path::new("meta.json"),
        json!({
            "schemaVersion": 1,
            "lastOpenDate": today,
            "hasSample": false,
            "lastExportAt": null
        }),
        &mut warnings,
    );
    let (tasks, e_tasks) = read_json_with_recovery(
        data_dir,
        Path::new("tasks.json"),
        Value::Array(vec![]),
        &mut warnings,
    );
    let (projects, e_proj) = read_json_with_recovery(
        data_dir,
        Path::new("projects.json"),
        Value::Array(vec![]),
        &mut warnings,
    );
    let (notes, e_notes) = read_json_with_recovery(
        data_dir,
        Path::new("notes.json"),
        Value::Array(vec![]),
        &mut warnings,
    );
    let (stickies, e_stickies) = read_json_with_recovery(
        data_dir,
        Path::new("stickies.json"),
        Value::Array(vec![]),
        &mut warnings,
    );
    let (members, e_mem) = read_json_with_recovery(
        data_dir,
        Path::new("members.json"),
        Value::Array(vec![]),
        &mut warnings,
    );
    let (assignments, e_asg) = read_json_with_recovery(
        data_dir,
        Path::new("assignments.json"),
        Value::Array(vec![]),
        &mut warnings,
    );

    // Load all weekly daily/*.json files
    let mut all_daily: Vec<Value> = Vec::new();
    let mut e_daily = false;
    let daily_dir = data_dir.join("daily");
    if daily_dir.is_dir() {
        let mut files: Vec<PathBuf> = fs::read_dir(&daily_dir)
            .ok()
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().and_then(|x| x.to_str()) == Some("json"))
            .collect();
        files.sort();

        for path in files {
            if let Some(fname) = path.file_name() {
                let rel = PathBuf::from("daily").join(fname);
                let (val, existed) =
                    read_json_with_recovery(data_dir, &rel, Value::Array(vec![]), &mut warnings);
                if existed {
                    e_daily = true;
                }
                if let Some(arr) = val.as_array() {
                    all_daily.extend(arr.iter().cloned());
                }
            }
        }
    }

    let is_new_workspace =
        !(e_meta || e_tasks || e_proj || e_notes || e_stickies || e_mem || e_asg || e_daily);

    Ok(WorkspaceBundle {
        meta,
        tasks,
        projects,
        notes,
        stickies,
        members,
        assignments,
        daily: Value::Array(all_daily),
        is_new_workspace,
        warnings,
    })
}

/// 提取实体记录中的毫秒时间戳字段（兼容整数与浮点序列化）
fn extract_timestamp_ms(item: &Value, field: &str) -> Option<i64> {
    let val = item.get(field)?;
    if let Some(n) = val.as_i64() {
        return Some(n);
    }
    if let Some(u) = val.as_u64() {
        return i64::try_from(u).ok();
    }
    val.as_f64().map(|f| f as i64)
}

/// 判断软删除记录是否已超过 3 天墓碑保留期
fn is_expired_tombstone(item: &Value, now_ms: i64) -> bool {
    match extract_timestamp_ms(item, "deletedAt") {
        Some(deleted_at) if deleted_at > 0 => now_ms.saturating_sub(deleted_at) > TOMBSTONE_TTL_MS,
        _ => false,
    }
}

/// 判断分片名是否为支持按 `id` 做记录级 LWW 合并的实体数组分片
fn is_mergeable_array_shard(shard: &str) -> bool {
    matches!(shard, "tasks" | "projects" | "notes" | "stickies")
}

/// 将前端传入的实体数组与磁盘已有数组按 `id` 执行记录级 LWW 合并并清理超过 3 天的过期墓碑
fn merge_array_shard_with_disk(full_path: &Path, incoming: Value) -> Value {
    let Value::Array(incoming_arr) = incoming else {
        return incoming;
    };

    let existing_arr = fs::read_to_string(full_path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|val| match val {
            Value::Array(arr) => Some(arr),
            _ => None,
        })
        .unwrap_or_default();

    let mut disk_map: HashMap<String, Value> = HashMap::new();
    let mut disk_order: Vec<String> = Vec::new();
    for item in existing_arr {
        if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
            if !id.is_empty() {
                if !disk_map.contains_key(id) {
                    disk_order.push(id.to_string());
                }
                disk_map.insert(id.to_string(), item);
            }
        }
    }

    let now_ms = unix_millis();
    let mut result: Vec<Value> = Vec::with_capacity(incoming_arr.len().max(disk_map.len()));
    let mut seen: HashSet<String> = HashSet::new();

    for inc in incoming_arr {
        let Some(id) = inc
            .get("id")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
        else {
            if !is_expired_tombstone(&inc, now_ms) {
                result.push(inc);
            }
            continue;
        };

        let chosen = if let Some(cur) = disk_map.get(&id) {
            let inc_ts = extract_timestamp_ms(&inc, "updatedAt").unwrap_or(0);
            let cur_ts = extract_timestamp_ms(cur, "updatedAt").unwrap_or(0);
            if inc_ts > cur_ts {
                inc
            } else if cur_ts > inc_ts {
                cur.clone()
            } else {
                // 同毫秒时间戳冲突时按软删除墓碑优先，避免并发删除被旧状态覆盖复活，其余情况以传入值为准
                let cur_deleted = extract_timestamp_ms(cur, "deletedAt").is_some_and(|ts| ts > 0);
                let inc_deleted = extract_timestamp_ms(&inc, "deletedAt").is_some_and(|ts| ts > 0);
                if cur_deleted && !inc_deleted {
                    cur.clone()
                } else {
                    inc
                }
            }
        } else {
            inc
        };

        seen.insert(id);
        if !is_expired_tombstone(&chosen, now_ms) {
            result.push(chosen);
        }
    }

    // 保留仅存在于磁盘上的记录（如移动端、便签或快捷小窗刚并发写入的新条目）
    for id in disk_order {
        if seen.contains(&id) {
            continue;
        }
        if let Some(item) = disk_map.remove(&id) {
            if !is_expired_tombstone(&item, now_ms) {
                result.push(item);
            }
        }
    }

    Value::Array(result)
}

/// 合并 `meta.json` 对象，避免旧快照覆盖更新的 `docOrder` 或 `lastOpenDate`
fn merge_meta_shard_with_disk(full_path: &Path, incoming: Value) -> Value {
    let Value::Object(mut inc_obj) = incoming else {
        return incoming;
    };
    let existing = fs::read_to_string(full_path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok());
    let Some(Value::Object(cur_obj)) = existing else {
        return Value::Object(inc_obj);
    };

    let inc_order_ts = inc_obj
        .get("docOrderUpdatedAt")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let cur_order_ts = cur_obj
        .get("docOrderUpdatedAt")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    if cur_order_ts > inc_order_ts {
        if let Some(doc_order) = cur_obj.get("docOrder") {
            inc_obj.insert("docOrder".to_string(), doc_order.clone());
        }
        inc_obj.insert("docOrderUpdatedAt".to_string(), json!(cur_order_ts));
    }

    if let (Some(cur_date), Some(inc_date)) = (
        cur_obj.get("lastOpenDate").and_then(|v| v.as_str()),
        inc_obj.get("lastOpenDate").and_then(|v| v.as_str()),
    ) {
        if cur_date > inc_date {
            inc_obj.insert("lastOpenDate".to_string(), json!(cur_date));
        }
    }

    Value::Object(inc_obj)
}

/// 保存数据分片（默认执行磁盘记录级 LWW 合并与 3 天墓碑清理）
#[allow(dead_code)]
pub fn save_shard(
    data_dir: &Path,
    shard: &str,
    payload_json: &str,
    tracker: &SelfWriteTracker,
) -> Result<SaveResult, String> {
    save_shard_with_options(data_dir, shard, payload_json, tracker, false)
}

/// 保存数据分片（支持通过 `replace = true` 显式全量覆盖，用于备份覆盖导入场景）
pub fn save_shard_with_options(
    data_dir: &Path,
    shard: &str,
    payload_json: &str,
    tracker: &SelfWriteTracker,
    replace: bool,
) -> Result<SaveResult, String> {
    let rel_path = shard_to_rel_path(shard)?;
    let parsed: Value = serde_json::from_str(payload_json)
        .map_err(|e| format!("Invalid JSON payload for shard {shard}: {e}"))?;

    let snapshot_created = ensure_daily_snapshot(data_dir).unwrap_or(false);

    let full_path = data_dir.join(rel_path);
    let final_val = if replace {
        parsed
    } else if is_mergeable_array_shard(shard) {
        merge_array_shard_with_disk(&full_path, parsed)
    } else if shard == "meta" {
        merge_meta_shard_with_disk(&full_path, parsed)
    } else {
        parsed
    };

    let pretty = serde_json::to_string_pretty(&final_val)
        .map_err(|e| format!("Failed to format JSON for shard {shard}: {e}"))?;

    tracker.record(&full_path);
    atomic_write_text(&full_path, &(pretty + "\n"))?;
    tracker.record(&full_path);

    Ok(SaveResult {
        shard: shard.to_string(),
        saved_at: unix_secs(),
        snapshot_created,
    })
}

/// 向 `tasks` 或 `notes` 分片原子前插单条记录（供快捷记录浮窗持统一写锁调用，防止多窗覆写）
pub fn append_shard_item(
    data_dir: &Path,
    shard: &str,
    item_json: &str,
    tracker: &SelfWriteTracker,
) -> Result<SaveResult, String> {
    if shard != "tasks" && shard != "notes" {
        return Err(format!("Unsupported quick capture shard: {shard}"));
    }
    let rel_path = shard_to_rel_path(shard)?;
    let incoming: Value = serde_json::from_str(item_json)
        .map_err(|e| format!("Invalid quick capture item JSON: {e}"))?;
    let incoming_id = incoming
        .get("id")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Quick capture item missing valid id".to_string())?
        .to_string();

    let snapshot_created = ensure_daily_snapshot(data_dir).unwrap_or(false);
    let full_path = data_dir.join(rel_path);

    let existing_arr = fs::read_to_string(&full_path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|val| match val {
            Value::Array(arr) => Some(arr),
            _ => None,
        })
        .unwrap_or_default();

    let now_ms = unix_millis();
    let mut next_arr: Vec<Value> = Vec::with_capacity(existing_arr.len() + 1);
    next_arr.push(incoming);
    for item in existing_arr {
        let same_id = item
            .get("id")
            .and_then(|v| v.as_str())
            .is_some_and(|id| id == incoming_id);
        if !same_id && !is_expired_tombstone(&item, now_ms) {
            next_arr.push(item);
        }
    }

    let pretty = serde_json::to_string_pretty(&Value::Array(next_arr))
        .map_err(|e| format!("Failed to format JSON for shard {shard}: {e}"))?;
    tracker.record(&full_path);
    atomic_write_text(&full_path, &(pretty + "\n"))?;
    tracker.record(&full_path);

    Ok(SaveResult {
        shard: shard.to_string(),
        saved_at: unix_secs(),
        snapshot_created,
    })
}

pub fn export_markdown_report(
    data_dir: &Path,
    week_key: &str,
    content: &str,
) -> Result<String, String> {
    if !validate_report_key(week_key) {
        return Err(format!("Invalid report key: {week_key}"));
    }
    let path = data_dir.join("reports").join(format!("{week_key}.md"));
    atomic_write_text(&path, content)?;
    Ok(path.to_string_lossy().to_string())
}

/// 递归复制目录（跳过符号链接与临时 `.tmp` 文件），用于完整迁移知识库 `docs/` 与复盘 `reports/`
fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    if !src.is_dir() {
        return Ok(());
    }
    fs::create_dir_all(dst)
        .map_err(|e| format!("Failed to create directory {}: {e}", dst.display()))?;
    let entries = fs::read_dir(src)
        .map_err(|e| format!("Failed to read directory {}: {e}", src.display()))?;
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        let path = entry.path();
        let Some(fname) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if fname.ends_with(".tmp") || fname == ".DS_Store" || fname == "Thumbs.db" {
            continue;
        }
        let target = dst.join(fname);
        if ft.is_dir() {
            copy_dir_recursive(&path, &target)?;
        } else if ft.is_file() {
            fs::copy(&path, &target).map_err(|e| {
                format!(
                    "Failed to copy {} to {}: {e}",
                    path.display(),
                    target.display()
                )
            })?;
        }
    }
    Ok(())
}

pub fn copy_workspace_files(src_dir: &Path, dst_dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dst_dir)
        .map_err(|e| format!("Failed to create destination {}: {e}", dst_dir.display()))?;

    let top_shards = [
        "meta.json",
        "tasks.json",
        "projects.json",
        "notes.json",
        "stickies.json",
        "members.json",
        "assignments.json",
    ];

    for name in &top_shards {
        let src = src_dir.join(name);
        if src.is_file() {
            let content = fs::read_to_string(&src)
                .map_err(|e| format!("Failed reading {}: {e}", src.display()))?;
            atomic_write_text(&dst_dir.join(name), &content)?;
        }
    }

    let daily_src = src_dir.join("daily");
    if daily_src.is_dir() {
        let daily_dst = dst_dir.join("daily");
        fs::create_dir_all(&daily_dst)
            .map_err(|e| format!("Failed to create daily dir {}: {e}", daily_dst.display()))?;
        if let Ok(entries) = fs::read_dir(&daily_src) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().and_then(|e| e.to_str()) == Some("json") {
                    if let Some(fname) = path.file_name() {
                        let content = fs::read_to_string(&path)
                            .map_err(|e| format!("Failed reading {}: {e}", path.display()))?;
                        atomic_write_text(&daily_dst.join(fname), &content)?;
                    }
                }
            }
        }
    }

    let att_src = src_dir.join("attachments");
    if att_src.is_dir() {
        let att_dst = dst_dir.join("attachments");
        fs::create_dir_all(&att_dst)
            .map_err(|e| format!("Failed to create attachments dir {}: {e}", att_dst.display()))?;
        if let Ok(entries) = fs::read_dir(&att_src) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_file() {
                    if let Some(fname) = path.file_name() {
                        let _ = fs::copy(&path, att_dst.join(fname));
                    }
                }
            }
        }
    }

    // 同步完整拷贝知识库（docs/）与导出的复盘报告（reports/）
    copy_dir_recursive(&src_dir.join("docs"), &dst_dir.join("docs"))?;
    copy_dir_recursive(&src_dir.join("reports"), &dst_dir.join("reports"))?;

    Ok(())
}

fn sanitize_ext(file_name: &str, fallback: &str) -> String {
    let raw = Path::new(file_name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or(fallback);
    let clean: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(12)
        .collect::<String>()
        .to_lowercase();
    if clean.is_empty() {
        fallback.to_string()
    } else {
        clean
    }
}

pub fn infer_mime_type(ext: &str) -> String {
    match ext.to_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "heic" => "image/heic",
        "heif" => "image/heif",
        "pdf" => "application/pdf",
        "md" => "text/markdown",
        "txt" => "text/plain",
        "json" => "application/json",
        "csv" => "text/csv",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "zip" => "application/zip",
        _ => "application/octet-stream",
    }
    .to_string()
}

fn generate_attachment_id() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let pid = std::process::id();
    let seq = ATT_ID_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("att-{nanos:x}-{pid:x}-{seq:x}")
}

/// Strictly resolves `attachments/<safe-filename>` inside `data_dir`, blocking any traversal.
pub fn resolve_attachment_path(data_dir: &Path, rel_path: &str) -> Result<PathBuf, String> {
    let stripped = rel_path
        .strip_prefix("attachments/")
        .ok_or_else(|| format!("Invalid attachment relative path: {rel_path}"))?;
    if stripped.is_empty()
        || stripped.contains('/')
        || stripped.contains('\\')
        || stripped.contains("..")
        || stripped.starts_with('.')
    {
        return Err(format!("Unsafe attachment filename: {rel_path}"));
    }
    Ok(data_dir.join("attachments").join(stripped))
}

pub fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| format!("Invalid target path: {}", target.display()))?;
    fs::create_dir_all(parent)
        .map_err(|e| format!("Failed to create directory {}: {e}", parent.display()))?;

    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Invalid filename".to_string())?;
    let tmp_path = next_temp_path(parent, file_name);

    {
        let mut f = File::create(&tmp_path)
            .map_err(|e| format!("Failed to create temp file: {e}"))?;
        f.write_all(bytes)
            .map_err(|e| format!("Failed to write temp file: {e}"))?;
        f.sync_all()
            .map_err(|e| format!("Failed to sync temp file: {e}"))?;
    }

    fs::rename(&tmp_path, target).map_err(|e| {
        let _ = fs::remove_file(&tmp_path);
        format!("Failed to finalize attachment {}: {e}", target.display())
    })
}

pub fn import_attachment_file(
    data_dir: &Path,
    source_path: &Path,
) -> Result<StoredAttachmentMeta, String> {
    if !source_path.is_file() {
        return Err(format!("Source file does not exist: {}", source_path.display()));
    }
    let bytes = fs::read(source_path)
        .map_err(|e| format!("Failed to read source file {}: {e}", source_path.display()))?;
    let name = source_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file")
        .to_string();
    let ext = sanitize_ext(&name, "bin");
    let mime = infer_mime_type(&ext);
    save_attachment_bytes(data_dir, &name, &mime, &bytes)
}

fn percent_decode_utf8(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                out.push(((hi << 4) | lo) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

pub fn normalize_pasted_local_path(raw: &str) -> Option<PathBuf> {
    let mut s = raw.trim().to_string();
    if s.is_empty() {
        return None;
    }
    if (s.starts_with('"') && s.ends_with('"')) || (s.starts_with('\'') && s.ends_with('\'')) {
        if s.len() >= 2 {
            s = s[1..s.len() - 1].trim().to_string();
        }
    }
    if let Some(rest) = s.strip_prefix("file://localhost") {
        s = percent_decode_utf8(rest);
    } else if let Some(rest) = s.strip_prefix("file://") {
        let decoded = percent_decode_utf8(rest);
        // Handle Windows file:///C:/path -> C:/path
        if decoded.len() >= 3
            && decoded.as_bytes()[0] == b'/'
            && decoded.as_bytes()[1].is_ascii_alphabetic()
            && decoded.as_bytes()[2] == b':'
        {
            s = decoded[1..].to_string();
        } else {
            s = decoded;
        }
    }

    // Unescape shell-escaped spaces/chars from macOS Finder/Terminal paste if raw path doesn't exist
    if !Path::new(&s).exists() && s.contains("\\ ") {
        s = s.replace("\\ ", " ");
    }

    if let Some(rest) = s.strip_prefix("~/") {
        let home = std::env::var_os("HOME")
            .or_else(|| std::env::var_os("USERPROFILE"))
            .map(PathBuf::from);
        if let Some(home) = home {
            return Some(home.join(rest));
        }
    }

    let p = PathBuf::from(&s);
    if p.is_absolute() {
        Some(p)
    } else {
        None
    }
}

/// Checks whether a pasted local path string points to a real file on disk; if so, imports it
/// into `<dataDir>/attachments/` and returns its metadata. Returns `Ok(None)` for non-files.
pub fn try_import_local_path(
    data_dir: &Path,
    raw_path: &str,
) -> Result<Option<StoredAttachmentMeta>, String> {
    let Some(candidate) = normalize_pasted_local_path(raw_path) else {
        return Ok(None);
    };
    if !candidate.is_file() {
        return Ok(None);
    }
    import_attachment_file(data_dir, &candidate).map(Some)
}

pub fn save_attachment_bytes(
    data_dir: &Path,
    file_name: &str,
    mime_type: &str,
    bytes: &[u8],
) -> Result<StoredAttachmentMeta, String> {
    const MAX_BYTES: usize = 50 * 1024 * 1024; // 50 MiB safety guard
    if bytes.len() > MAX_BYTES {
        return Err("Attachment exceeds 50 MB size limit".to_string());
    }
    let fallback_ext = match mime_type {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        "image/gif" => "gif",
        "image/bmp" => "bmp",
        "image/avif" => "avif",
        "application/pdf" => "pdf",
        _ => "bin",
    };
    let ext = sanitize_ext(file_name, fallback_ext);
    let id = generate_attachment_id();
    let stored_name = format!("{id}.{ext}");
    let rel_path = format!("attachments/{stored_name}");
    let target = resolve_attachment_path(data_dir, &rel_path)?;

    atomic_write_bytes(&target, bytes)?;

    let clean_display_name = if file_name.trim().is_empty() {
        stored_name
    } else {
        file_name.trim().to_string()
    };
    let resolved_mime = if mime_type.trim().is_empty() || mime_type == "application/octet-stream" {
        infer_mime_type(&ext)
    } else {
        mime_type.to_string()
    };

    Ok(StoredAttachmentMeta {
        id,
        name: clean_display_name,
        rel_path,
        mime_type: resolved_mime,
        size: bytes.len() as u64,
    })
}

fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((triple >> 6) & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(triple & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

pub fn read_attachment_data_url(data_dir: &Path, rel_path: &str) -> Result<String, String> {
    let full = resolve_attachment_path(data_dir, rel_path)?;
    let bytes = fs::read(&full)
        .map_err(|e| format!("Failed to read attachment {}: {e}", full.display()))?;
    let ext = sanitize_ext(rel_path, "bin");
    let mime = infer_mime_type(&ext);
    Ok(format!("data:{mime};base64,{}", encode_base64(&bytes)))
}

/// 删除附件文件前先统一校验磁盘活跃任务/灵感/分配分片与 `<dataDir>/docs/**/*.md` 引用；若仍被任一处引用则安全跳过
pub fn delete_attachment_file(data_dir: &Path, rel_path: &str) -> Result<(), String> {
    let full = resolve_attachment_path(data_dir, rel_path)?;
    for shard_file in ["tasks.json", "assignments.json", "notes.json"] {
        let p = data_dir.join(shard_file);
        if let Ok(raw) = fs::read_to_string(&p) {
            if let Ok(Value::Array(items)) = serde_json::from_str::<Value>(&raw) {
                for item in items {
                    let deleted = extract_timestamp_ms(&item, "deletedAt")
                        .is_some_and(|ts| ts > 0);
                    if deleted {
                        continue;
                    }
                    if let Some(Value::Array(atts)) = item.get("attachments") {
                        for att in atts {
                            if att.get("relPath").and_then(|v| v.as_str()) == Some(rel_path) {
                                return Ok(());
                            }
                        }
                    }
                }
            }
        }
    }
    let mut doc_refs = HashSet::<String>::new();
    collect_doc_attachment_refs(&data_dir.join("docs"), &mut doc_refs);
    if doc_refs.contains(rel_path) {
        return Ok(());
    }
    if full.is_file() {
        fs::remove_file(&full)
            .map_err(|e| format!("Failed to delete attachment {}: {e}", full.display()))?;
    }
    Ok(())
}

/// Extracts all `attachments/<filename>` references from Markdown files under `<dataDir>/docs/`.
fn collect_doc_attachment_refs(dir: &Path, referenced: &mut std::collections::HashSet<String>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name.starts_with('.') {
            continue;
        }
        if path.is_dir() {
            collect_doc_attachment_refs(&path, referenced);
        } else if path.is_file() && name.to_lowercase().ends_with(".md") {
            if let Ok(content) = fs::read_to_string(&path) {
                let mut rest = content.as_str();
                while let Some(idx) = rest.find("attachments/") {
                    // 检查 attachments/ 之前是否被 CommonMark 尖括号 (<...>) 包裹（支持含空格文件名）
                    let before = &rest[..idx];
                    let in_angle = before
                        .rfind('<')
                        .map(|lt| !before[lt + 1..].contains(['>', '\n', '\r']))
                        .unwrap_or(false);
                    let after = &rest[idx + "attachments/".len()..];
                    let end = if in_angle {
                        after
                            .find(|c: char| matches!(c, '>' | '\r' | '\n' | '?' | '#'))
                            .unwrap_or(after.len())
                    } else {
                        after
                            .find(|c: char| {
                                matches!(
                                    c,
                                    ')' | '"' | '\'' | '>' | ' ' | '\t' | '\r' | '\n' | '?' | '#'
                                )
                            })
                            .unwrap_or(after.len())
                    };
                    let fname = after[..end].trim();
                    if !fname.is_empty() && !fname.contains('/') && !fname.contains('\\') {
                        referenced.insert(format!("attachments/{fname}"));
                    }
                    rest = &after[end..];
                }
            }
        }
    }
}

/// Scans `attachments/` and deletes files not referenced by tasks/assignments/notes or `docs/**/*.md`.
pub fn cleanup_orphan_attachments(data_dir: &Path) -> Result<OrphanCleanupResult, String> {
    let att_dir = data_dir.join("attachments");
    if !att_dir.is_dir() {
        return Ok(OrphanCleanupResult {
            removed_count: 0,
            freed_bytes: 0,
        });
    }

    let mut referenced = std::collections::HashSet::<String>::new();
    for shard_file in ["tasks.json", "assignments.json", "notes.json"] {
        let p = data_dir.join(shard_file);
        if let Ok(raw) = fs::read_to_string(&p) {
            if let Ok(Value::Array(items)) = serde_json::from_str::<Value>(&raw) {
                for item in items {
                    if let Some(Value::Array(atts)) = item.get("attachments") {
                        for att in atts {
                            if let Some(rel) = att.get("relPath").and_then(|v| v.as_str()) {
                                referenced.insert(rel.to_string());
                            }
                        }
                    }
                }
            }
        }
    }
    collect_doc_attachment_refs(&data_dir.join("docs"), &mut referenced);

    let mut removed_count = 0usize;
    let mut freed_bytes = 0u64;

    if let Ok(entries) = fs::read_dir(&att_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(fname) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if fname.starts_with('.') || fname.ends_with(".tmp") {
                continue;
            }
            let rel = format!("attachments/{fname}");
            if !referenced.contains(&rel) {
                let sz = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
                if fs::remove_file(&path).is_ok() {
                    removed_count += 1;
                    freed_bytes += sz;
                }
            }
        }
    }

    Ok(OrphanCleanupResult {
        removed_count,
        freed_bytes,
    })
}

pub fn list_snapshots(data_dir: &Path) -> Vec<SnapshotInfo> {
    let snapshots_root = data_dir.join(".snapshots");
    let Ok(entries) = fs::read_dir(&snapshots_root) else {
        return vec![];
    };

    let mut out: Vec<SnapshotInfo> = entries
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            if !p.is_dir() {
                return None;
            }
            let name = p.file_name()?.to_str()?.to_string();
            if !is_date_snapshot_name(&name) {
                return None;
            }
            let top_count = fs::read_dir(&p)
                .ok()
                .into_iter()
                .flatten()
                .flatten()
                .filter(|f| f.path().extension().and_then(|x| x.to_str()) == Some("json"))
                .count();
            let daily_count = fs::read_dir(p.join("daily"))
                .ok()
                .into_iter()
                .flatten()
                .flatten()
                .filter(|f| f.path().extension().and_then(|x| x.to_str()) == Some("json"))
                .count();
            Some(SnapshotInfo {
                date_key: name,
                file_count: top_count + daily_count,
            })
        })
        .collect();

    out.sort_by(|a, b| b.date_key.cmp(&a.date_key));
    out
}

pub fn restore_snapshot(
    data_dir: &Path,
    date_key: &str,
    tracker: &SelfWriteTracker,
) -> Result<WorkspaceBundle, String> {
    if !is_date_snapshot_name(date_key) {
        return Err(format!("Invalid snapshot date key: {date_key}"));
    }
    let snap_dir = data_dir.join(".snapshots").join(date_key);
    if !snap_dir.is_dir() {
        return Err(format!("Snapshot {date_key} not found"));
    }

    // Preserve current live state before restoring
    let pre_restore_dir = data_dir
        .join(".snapshots")
        .join(format!("pre-restore-{}", unix_secs()));
    let _ = copy_workspace_files(data_dir, &pre_restore_dir);

    let top_shards = [
        "meta.json",
        "tasks.json",
        "projects.json",
        "notes.json",
        "stickies.json",
        "members.json",
        "assignments.json",
    ];
    for name in &top_shards {
        let src = snap_dir.join(name);
        if src.is_file() {
            let content = fs::read_to_string(&src)
                .map_err(|e| format!("Failed reading snapshot {}: {e}", src.display()))?;
            let dst = data_dir.join(name);
            tracker.record(&dst);
            atomic_write_text(&dst, &content)?;
            tracker.record(&dst);
        }
    }

    let snap_daily = snap_dir.join("daily");
    if snap_daily.is_dir() {
        let dst_daily = data_dir.join("daily");
        fs::create_dir_all(&dst_daily)
            .map_err(|e| format!("Failed to prepare daily dir: {e}"))?;
        if let Ok(entries) = fs::read_dir(&snap_daily) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().and_then(|e| e.to_str()) == Some("json") {
                    if let Some(fname) = path.file_name() {
                        let content = fs::read_to_string(&path)
                            .map_err(|e| format!("Failed reading {}: {e}", path.display()))?;
                        let dst = dst_daily.join(fname);
                        tracker.record(&dst);
                        atomic_write_text(&dst, &content)?;
                        tracker.record(&dst);
                    }
                }
            }
        }
    }

    load_workspace(data_dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn atomic_write_saves_pretty_lf_json_and_leaves_no_tmp() {
        let tmp = TempDir::new().unwrap();
        let tracker = SelfWriteTracker::default();
        let res = save_shard(tmp.path(), "tasks", r#"[{"id":"1","title":"Test"}]"#, &tracker);
        assert!(res.is_ok());

        let raw = fs::read_to_string(tmp.path().join("tasks.json")).unwrap();
        assert!(!raw.contains("\r\n"));
        assert!(raw.contains("\"title\": \"Test\""));

        let leftover_tmp = fs::read_dir(tmp.path())
            .unwrap()
            .flatten()
            .any(|e| e.file_name().to_string_lossy().ends_with(".tmp"));
        assert!(!leftover_tmp);
    }

    #[test]
    fn rejects_invalid_shard_and_path_traversal() {
        let tmp = TempDir::new().unwrap();
        let tracker = SelfWriteTracker::default();
        assert!(save_shard(tmp.path(), "../evil", "[]", &tracker).is_err());
        assert!(save_shard(tmp.path(), "daily:../../etc", "[]", &tracker).is_err());
        assert!(save_shard(tmp.path(), "daily:2026-W47", "[]", &tracker).is_ok());
    }

    #[test]
    fn rotates_snapshots_to_keep_latest_seven() {
        let tmp = TempDir::new().unwrap();
        atomic_write_text(&tmp.path().join("tasks.json"), "[]\n").unwrap();

        for day in 1..=10 {
            let key = format!("2026-11-{day:02}");
            ensure_daily_snapshot_for_date(tmp.path(), &key).unwrap();
        }

        let snaps = list_snapshots(tmp.path());
        assert_eq!(snaps.len(), 7);
        assert_eq!(snaps[0].date_key, "2026-11-10");
        assert_eq!(snaps[6].date_key, "2026-11-04");
    }

    #[test]
    fn corrupted_json_backs_up_and_recovers_from_snapshot() {
        let tmp = TempDir::new().unwrap();
        let tracker = SelfWriteTracker::default();
        save_shard(tmp.path(), "tasks", r#"[{"id":"good"}]"#, &tracker).unwrap();
        ensure_daily_snapshot_for_date(tmp.path(), "2026-11-20").unwrap();

        // Corrupt live tasks.json
        fs::write(tmp.path().join("tasks.json"), "{broken json!!!").unwrap();

        let loaded = load_workspace(tmp.path()).unwrap();
        assert_eq!(loaded.tasks.as_array().unwrap().len(), 1);
        assert_eq!(loaded.tasks[0]["id"], "good");
        assert!(!loaded.warnings.is_empty());

        let has_corrupted_bak = fs::read_dir(tmp.path())
            .unwrap()
            .flatten()
            .any(|e| e.file_name().to_string_lossy().contains(".corrupted."));
        assert!(has_corrupted_bak);
    }

    #[test]
    fn saves_reads_and_deletes_attachments_safely() {
        let tmp = TempDir::new().unwrap();
        let meta = save_attachment_bytes(tmp.path(), "mockup.png", "image/png", &[137, 80, 78, 71])
            .unwrap();
        assert!(meta.rel_path.starts_with("attachments/"));
        assert!(meta.rel_path.ends_with(".png"));
        assert_eq!(meta.size, 4);

        let data_url = read_attachment_data_url(tmp.path(), &meta.rel_path).unwrap();
        assert!(data_url.starts_with("data:image/png;base64,"));

        // Path traversal must be rejected
        assert!(resolve_attachment_path(tmp.path(), "attachments/../tasks.json").is_err());
        assert!(resolve_attachment_path(tmp.path(), "../secret.txt").is_err());

        // Copy workspace carries attachments over
        let dst = TempDir::new().unwrap();
        copy_workspace_files(tmp.path(), dst.path()).unwrap();
        assert!(resolve_attachment_path(dst.path(), &meta.rel_path).unwrap().is_file());

        delete_attachment_file(tmp.path(), &meta.rel_path).unwrap();
        assert!(!resolve_attachment_path(tmp.path(), &meta.rel_path).unwrap().exists());
    }

    #[test]
    fn cleans_up_only_unreferenced_orphan_attachments() {
        let tmp = TempDir::new().unwrap();
        let tracker = SelfWriteTracker::default();
        let keep = save_attachment_bytes(tmp.path(), "keep.png", "image/png", &[1, 2, 3, 4]).unwrap();
        let doc_keep = save_attachment_bytes(tmp.path(), "doc-shot.png", "image/png", &[9, 9, 9]).unwrap();
        let orphan = save_attachment_bytes(tmp.path(), "orphan.pdf", "application/pdf", &[5, 6, 7, 8, 9]).unwrap();

        let tasks_json = format!(
            r#"[{{"id":"t1","title":"Has att","attachments":[{{"id":"a1","kind":"image","name":"keep.png","relPath":"{}"}}]}}]"#,
            keep.rel_path
        );
        save_shard(tmp.path(), "tasks", &tasks_json, &tracker).unwrap();

        // Reference doc_keep solely from a nested Knowledge Base .md file
        let nested_docs = tmp.path().join("docs").join("工作");
        fs::create_dir_all(&nested_docs).unwrap();
        fs::write(
            nested_docs.join("架构.md"),
            format!("# 架构\n\n![图](../../{})\n", doc_keep.rel_path),
        )
        .unwrap();

        let res = cleanup_orphan_attachments(tmp.path()).unwrap();
        assert_eq!(res.removed_count, 1);
        assert_eq!(res.freed_bytes, 5);
        assert!(resolve_attachment_path(tmp.path(), &keep.rel_path).unwrap().is_file());
        assert!(resolve_attachment_path(tmp.path(), &doc_keep.rel_path).unwrap().is_file());
        assert!(!resolve_attachment_path(tmp.path(), &orphan.rel_path).unwrap().exists());
    }

    #[test]
    fn imports_pasted_local_paths_and_ignores_missing_ones() {
        let data = TempDir::new().unwrap();
        let src_dir = TempDir::new().unwrap();
        let img = src_dir.path().join("screen shot 中文.png");
        fs::write(&img, &[137, 80, 78, 71, 13, 10]).unwrap();

        // Raw quoted path
        let quoted = format!("\"{}\"", img.display());
        let imported = try_import_local_path(data.path(), &quoted).unwrap().unwrap();
        assert_eq!(imported.name, "screen shot 中文.png");
        assert_eq!(imported.mime_type, "image/png");
        assert!(resolve_attachment_path(data.path(), &imported.rel_path).unwrap().is_file());

        // file:// URI with percent-encoded space
        let encoded = format!(
            "file://{}",
            img.to_string_lossy().replace(' ', "%20")
        );
        let imported2 = try_import_local_path(data.path(), &encoded).unwrap().unwrap();
        assert_eq!(imported2.name, "screen shot 中文.png");

        // Non-existent path returns Ok(None) cleanly
        let missing = try_import_local_path(data.path(), "/nonexistent/path/ghost.png").unwrap();
        assert!(missing.is_none());
    }

    #[test]
    fn deserializes_legacy_app_config_with_quick_capture_defaults() {
        let legacy = r#"{"dataDir":"/tmp/anchor","theme":"dark","accent":"blue","lang":"zh","closeToTray":true}"#;
        let mut cfg: AppConfig = serde_json::from_str(legacy).unwrap();
        cfg.normalize_storage_dirs(Path::new("/tmp/default/Anchor"));
        assert!(cfg.quick_capture_enabled);
        assert_eq!(cfg.quick_capture_shortcut, default_quick_capture_shortcut());
        assert_eq!(cfg.quick_capture_default_mode, "last");
        assert_eq!(cfg.storage_mode, "local");
        assert_eq!(cfg.local_data_dir, "/tmp/anchor");
        assert_ne!(cfg.local_data_dir, cfg.git_data_dir);
        assert_eq!(cfg.data_dir, "/tmp/anchor");
        assert_eq!(cfg.ui_accent, "brass");
        assert_eq!(cfg.ui_skin, "nautical");
        assert_eq!(cfg.ignored_update_version, "");
    }

    #[test]
    fn normalizes_valid_and_invalid_ui_skin_values() {
        assert_eq!(normalize_ui_skin("lapis"), "lapis");
        assert_eq!(normalize_ui_skin("frost-night"), "frost-night");
        assert_eq!(normalize_ui_skin("pure-print"), "pure-print");
        assert_eq!(normalize_ui_skin("unknown-theme"), "nautical");
        let raw = r#"{"dataDir":"/tmp/anchor","uiSkin":"invalid_skin"}"#;
        let mut cfg: AppConfig = serde_json::from_str(raw).unwrap();
        assert!(cfg.normalize_storage_dirs(Path::new("/tmp/default/Anchor")));
        assert_eq!(cfg.ui_skin, "nautical");
    }

    #[test]
    fn migrates_legacy_git_config_into_isolated_git_and_local_dirs() {
        let base = Path::new("docs").join("Anchor");
        let expected_local = Path::new("docs").join("Anchor-Local");
        let legacy = serde_json::json!({
            "dataDir": base.to_string_lossy(),
            "gitRemoteUrl": "https://gitee.com/demo/anchor.git"
        })
        .to_string();
        let mut cfg: AppConfig = serde_json::from_str(&legacy).unwrap();
        cfg.normalize_storage_dirs(&base);
        assert_eq!(cfg.storage_mode, "git");
        assert_eq!(Path::new(&cfg.git_data_dir), base.as_path());
        assert_eq!(Path::new(&cfg.local_data_dir), expected_local.as_path());
        assert_eq!(Path::new(&cfg.data_dir), base.as_path());
    }

    #[test]
    fn copy_workspace_files_excludes_git_metadata() {
        let src = TempDir::new().unwrap();
        let dst = TempDir::new().unwrap();
        let tracker = SelfWriteTracker::default();
        save_shard(src.path(), "tasks", r#"[{"id":"t1","title":"Keep"}]"#, &tracker).unwrap();
        fs::create_dir_all(src.path().join(".git")).unwrap();
        fs::write(src.path().join(".git").join("HEAD"), "ref: refs/heads/main\n").unwrap();

        copy_workspace_files(src.path(), dst.path()).unwrap();
        assert!(dst.path().join("tasks.json").is_file());
        assert!(!dst.path().join(".git").exists());
    }

    #[test]
    fn validates_multi_range_report_keys_safely() {
        let tmp = TempDir::new().unwrap();
        for ok_key in [
            "2026-11-25",
            "2026-W48",
            "2026-11",
            "2026",
            "2026-11-01_to_2026-11-25",
        ] {
            let p = export_markdown_report(tmp.path(), ok_key, "# Report\n").unwrap();
            assert!(Path::new(&p).is_file());
        }
        for bad_key in ["", "202", "../evil", "a/b", "2026 11", "-bad"] {
            assert!(export_markdown_report(tmp.path(), bad_key, "# Bad\n").is_err());
        }
    }
}
