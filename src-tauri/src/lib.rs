#[cfg(target_os = "macos")]
mod clipboard_macos;
mod clipboard_monitor;
mod clipboard_store;
#[cfg(target_os = "windows")]
mod clipboard_win;
mod docs;
mod git_sync;
mod mobile_server;
mod mobile_tunnel;
mod ocr;
#[cfg(target_os = "macos")]
mod ocr_macos;
#[cfg(target_os = "windows")]
mod ocr_win;
mod pdf_export;
mod permissions;
mod quick_capture;
mod screenshot;
mod sticky;
mod storage;
mod translate;
mod tray;
mod watcher;

use clipboard_monitor::{
    ensure_clothesline_window, hide_clothesline_window, start_clipboard_background_tasks,
    ClipboardPolicy, ClipboardRuntime, PasteClipboardResult, CLIPBOARD_WINDOW_LABEL,
};
use clipboard_store::{ClipboardItem, ClipboardStats};
use ocr::{ocr_screenshot_region_blocking, OcrResult};
use permissions::MacosPermissionsStatus;
use screenshot::{
    close_all_pin_windows, close_pin_window, complete_screenshot_copy, copy_pin_image,
    copy_screenshot_color, copy_screenshot_text, decode_base64, ensure_screenshot_overlay_window,
    hide_screenshot_overlay, pin_clipboard_image_blocking, pin_id_from_label,
    pin_screenshot_blocking, reveal_screenshot_overlay, save_pin_image_blocking,
    save_screenshot_file_blocking, set_pin_opacity, start_screenshot_blocking, LogicalRect,
    ScreenPinMeta, ScreenshotMonitorSession, ScreenshotRuntime, SCREENSHOT_OVERLAY_LABEL,
};
use translate::{
    open_os_language_settings, LocalRouteCheckResult, MacosDownloadResult, NativeTranslateResult,
    TranslateRuntime, TranslationEngineInfo, TranslationLangPackStatus,
};

use docs::{
    create_doc_folder, delete_doc_entry, import_doc_paths_into_dir, import_md_file_into_dir,
    import_md_folder_into_dir, list_docs_tree, read_doc_file, rename_doc_entry, resolve_doc_path,
    search_docs, write_doc_file, DocEntry, DocFileContent, DocSearchHit, FolderImportResult,
    PathsImportResult,
};

use git_sync::{
    get_git_status, git_clone_into_dir, git_commit_and_push, git_init_bind, git_pull_prepare,
    git_test_connection, GitAuth, GitConnectionResult, GitPullResult, GitPushResult, GitStatus,
};
use quick_capture::{
    ensure_quick_capture_window, hide_quick_capture_window, sync_all_global_shortcuts,
    toggle_quick_capture_window, GlobalShortcutsSpec, QUICK_CAPTURE_LABEL,
};
use sticky::{
    apply_sticky_opacity, apply_sticky_pinned, capture_window_bounds, close_all_sticky_windows,
    close_sticky_window, find_sticky_in_file, open_auto_open_stickies,
    open_new_draft_sticky_window, open_sticky_window, sticky_id_from_label,
    update_sticky_pinned_in_file, upsert_sticky_in_file, StickyBounds, StickyState,
};
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;
use storage::{
    append_shard_item, cleanup_orphan_attachments, copy_workspace_files, delete_attachment_file,
    derive_sibling_dir, export_markdown_report, import_attachment_file, list_snapshots,
    load_app_config, load_workspace, read_attachment_data_url, resolve_attachment_path,
    restore_snapshot, save_app_config, save_attachment_bytes, save_shard_with_options,
    try_import_local_path, AppConfig, OrphanCleanupResult, SaveResult, SelfWriteTracker,
    SnapshotInfo, StoredAttachmentMeta, SwitchStorageModeResult, WorkspaceBundle,
};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use mobile_server::{
    default_dist_asset_loader, MobileServerState, MobileServerStatus, MobileUiPrefs, StaticAsset,
};
use tray::{setup_tray, update_tray_badge, update_tray_mobile_status};
use watcher::{start_watcher, WatcherState};

struct ExitFlushSession {
    request_id: String,
    expected_windows: HashSet<String>,
    acked_windows: HashSet<String>,
    done_tx: Option<mpsc::Sender<()>>,
}

/// 退出前刷盘协调器：在托盘退出或主窗真正关闭前协调主窗口与全部桌面便签窗口落盘内存草稿
struct ExitFlushCoordinator {
    exiting: AtomicBool,
    seq: AtomicU64,
    active: Mutex<Option<ExitFlushSession>>,
}

impl ExitFlushCoordinator {
    fn new() -> Self {
        Self {
            exiting: AtomicBool::new(false),
            seq: AtomicU64::new(1),
            active: Mutex::new(None),
        }
    }

    fn acknowledge(&self, request_id: &str, window_label: &str) {
        let mut guard = self.active.lock().unwrap_or_else(|e| e.into_inner());
        let Some(session) = guard.as_mut() else {
            return;
        };
        if session.request_id != request_id {
            return;
        }
        session.acked_windows.insert(window_label.to_string());
        if session
            .expected_windows
            .iter()
            .all(|w| session.acked_windows.contains(w))
        {
            if let Some(tx) = session.done_tx.take() {
                let _ = tx.send(());
            }
        }
    }
}

/// 发起优雅退出：先通知主窗口与已开便签窗口刷盘（带 1500ms 硬超时防卡死），完成后再停服退出
pub fn request_graceful_exit(app: &AppHandle) {
    let Some(coord) = app.try_state::<Arc<ExitFlushCoordinator>>() else {
        if let Some(mobile) = app.try_state::<MobileServerState>() {
            let _ = mobile.stop();
        }
        app.exit(0);
        return;
    };
    if coord
        .exiting
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }

    let mut targets: HashSet<String> = HashSet::new();
    if app.get_webview_window("main").is_some() {
        targets.insert("main".to_string());
    }
    for (label, _) in app.webview_windows() {
        if sticky_id_from_label(&label).is_some() {
            targets.insert(label);
        }
    }

    if targets.is_empty() {
        if let Some(mobile) = app.try_state::<MobileServerState>() {
            let _ = mobile.stop();
        }
        app.exit(0);
        return;
    }

    let request_id = format!("exit-{}", coord.seq.fetch_add(1, Ordering::Relaxed));
    let (done_tx, done_rx) = mpsc::channel::<()>();
    {
        let mut guard = coord.active.lock().unwrap_or_else(|e| e.into_inner());
        *guard = Some(ExitFlushSession {
            request_id: request_id.clone(),
            expected_windows: targets.clone(),
            acked_windows: HashSet::new(),
            done_tx: Some(done_tx),
        });
    }

    for label in &targets {
        let _ = app.emit_to(label.as_str(), "workspace://flush-before-exit", request_id.clone());
    }

    let app_handle = app.clone();
    std::thread::spawn(move || {
        let _ = done_rx.recv_timeout(Duration::from_millis(1500));
        if let Some(mobile) = app_handle.try_state::<MobileServerState>() {
            let _ = mobile.stop();
        }
        app_handle.exit(0);
    });
}

/// 供主窗口与桌面便签汇报退出前刷盘完成
#[tauri::command]
fn confirm_flush_before_exit_cmd(
    request_id: String,
    window_label: String,
    coordinator: State<'_, Arc<ExitFlushCoordinator>>,
) {
    coordinator.acknowledge(&request_id, &window_label);
}

struct AppRuntime {
    config_path: PathBuf,
    config: Mutex<AppConfig>,
    tracker: SelfWriteTracker,
    shard_lock: Arc<Mutex<()>>,
}

fn current_data_dir(state: &AppRuntime) -> PathBuf {
    let cfg = state.config.lock().unwrap();
    cfg.active_data_dir()
}

fn ensure_git_mode(state: &AppRuntime) -> Result<(), String> {
    let cfg = state.config.lock().unwrap();
    if cfg.storage_mode != "git" {
        return Err(
            "当前为本地明文存储模式，Git 同步已停用。请先切换至「Git 云端存储与同步」模式。"
                .to_string(),
        );
    }
    Ok(())
}

fn current_git_auth(state: &AppRuntime) -> (String, GitAuth) {
    let cfg = state.config.lock().unwrap();
    (
        cfg.git_branch.clone(),
        GitAuth {
            mode: cfg.git_auth_mode.clone(),
            username: cfg.git_username.clone(),
            token: cfg.git_token.clone(),
        },
    )
}

#[tauri::command]
fn get_app_config(state: State<'_, AppRuntime>) -> AppConfig {
    state.config.lock().unwrap().clone()
}

#[tauri::command]
fn save_app_config_cmd(
    app: AppHandle,
    mut config: AppConfig,
    state: State<'_, AppRuntime>,
) -> Result<AppConfig, String> {
    if config.storage_mode != "local" && config.storage_mode != "git" {
        config.storage_mode = "local".to_string();
    }
    config.data_dir = config.active_data_dir().to_string_lossy().to_string();
    save_app_config(&state.config_path, &config)?;
    {
        let mut guard = state.config.lock().unwrap();
        *guard = config.clone();
    }
    if let Some(cb) = app.try_state::<Arc<ClipboardRuntime>>() {
        cb.sync_policy(
            &app,
            ClipboardPolicy {
                enabled: config.clipboard_enabled,
                retention: config.clipboard_retention.clone(),
                max_size_mb: config.clipboard_max_size_mb,
                ignored_apps: config.clipboard_ignored_apps.clone(),
            },
        );
    }
    let _ = app.emit(
        "clipboard://prefs-changed",
        serde_json::json!({
            "theme": config.theme,
            "accent": config.accent,
            "lang": config.lang,
            "screenshotTranslateTargetLang": config.screenshot_translate_target_lang,
        }),
    );
    Ok(config)
}

#[tauri::command]
async fn pick_data_dir(app: AppHandle) -> Option<String> {
    let folder = app.dialog().file().blocking_pick_folder();
    folder.map(|fp| fp.to_string())
}

#[tauri::command]
fn switch_data_dir(
    app: AppHandle,
    target_dir: String,
    mode: String,
    state: State<'_, AppRuntime>,
    watcher_state: State<'_, WatcherState>,
) -> Result<WorkspaceBundle, String> {
    let target = PathBuf::from(target_dir.trim());
    if target.as_os_str().is_empty() {
        return Err("Target directory cannot be empty".to_string());
    }

    let current = current_data_dir(&state);
    if mode == "copy_current" && current != target {
        copy_workspace_files(&current, &target)?;
    } else {
        std::fs::create_dir_all(&target)
            .map_err(|e| format!("Failed to create target dir {}: {e}", target.display()))?;
    }

    {
        let mut cfg = state.config.lock().unwrap();
        let target_str = target.to_string_lossy().to_string();
        if cfg.storage_mode == "git" {
            cfg.git_data_dir = target_str.clone();
            if cfg.local_data_dir == target_str {
                cfg.local_data_dir = derive_sibling_dir(&target, "Anchor-Local")
                    .to_string_lossy()
                    .to_string();
            }
            let st = get_git_status(&target);
            if st.is_repo && !st.remote_url.is_empty() {
                cfg.git_remote_url = st.remote_url;
                cfg.git_branch = st.branch;
            }
        } else {
            cfg.local_data_dir = target_str.clone();
            if cfg.git_data_dir == target_str {
                cfg.git_data_dir = derive_sibling_dir(&target, "Anchor-Git")
                    .to_string_lossy()
                    .to_string();
            }
        }
        cfg.data_dir = target_str;
        save_app_config(&state.config_path, &cfg)?;
    }

    if let Ok(mut w_guard) = watcher_state.0.lock() {
        *w_guard = start_watcher(app.clone(), target.clone(), state.tracker.clone()).ok();
    }
    close_all_sticky_windows(&app, Some(&current), Some(&state.tracker));
    if let Some(mobile) = app.try_state::<MobileServerState>() {
        mobile.broadcast_external_change("workspace-switched");
    }

    load_workspace(&target)
}

#[tauri::command]
fn switch_storage_mode_cmd(
    app: AppHandle,
    mode: String,
    migration: String,
    state: State<'_, AppRuntime>,
    watcher_state: State<'_, WatcherState>,
) -> Result<SwitchStorageModeResult, String> {
    if mode != "local" && mode != "git" {
        return Err(format!("Unsupported storage mode: {mode}"));
    }

    let (src_dir, dst_dir, updated_cfg) = {
        let mut cfg = state.config.lock().unwrap();
        let src = cfg.active_data_dir();
        cfg.storage_mode = mode.clone();
        let dst = cfg.active_data_dir();
        if migration == "copy_current" && src != dst {
            copy_workspace_files(&src, &dst)?;
        } else {
            std::fs::create_dir_all(&dst)
                .map_err(|e| format!("Failed to create target dir {}: {e}", dst.display()))?;
        }
        cfg.data_dir = dst.to_string_lossy().to_string();
        if cfg.storage_mode == "git" {
            let st = get_git_status(&dst);
            if st.is_repo && !st.remote_url.is_empty() {
                cfg.git_remote_url = st.remote_url;
                cfg.git_branch = st.branch;
            }
        }
        save_app_config(&state.config_path, &cfg)?;
        (src, dst, cfg.clone())
    };

    if src_dir != dst_dir {
        if let Ok(mut w_guard) = watcher_state.0.lock() {
            *w_guard = start_watcher(app.clone(), dst_dir.clone(), state.tracker.clone()).ok();
        }
        close_all_sticky_windows(&app, Some(&src_dir), Some(&state.tracker));
        if let Some(mobile) = app.try_state::<MobileServerState>() {
            mobile.broadcast_external_change("workspace-switched");
        }
    }

    let workspace = load_workspace(&dst_dir)?;
    Ok(SwitchStorageModeResult {
        config: updated_cfg,
        workspace,
    })
}

#[tauri::command]
fn open_data_dir(app: AppHandle, state: State<'_, AppRuntime>) -> Result<(), String> {
    let dir = current_data_dir(&state);
    let _ = std::fs::create_dir_all(&dir);
    app.opener()
        .open_path(dir.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| format!("Failed to open data directory: {e}"))
}

#[tauri::command]
fn load_workspace_cmd(state: State<'_, AppRuntime>) -> Result<WorkspaceBundle, String> {
    let dir = current_data_dir(&state);
    load_workspace(&dir)
}

/// 保存工作区数据分片；默认与磁盘记录做 LWW 合并并清理 3 天过期墓碑，`replace = Some(true)` 时执行全量覆盖
#[tauri::command]
fn save_shard_cmd(
    app: AppHandle,
    shard: String,
    payload_json: String,
    replace: Option<bool>,
    state: State<'_, AppRuntime>,
) -> Result<SaveResult, String> {
    let dir = current_data_dir(&state);
    let res = {
        let _guard = state.shard_lock.lock().unwrap();
        save_shard_with_options(
            &dir,
            &shard,
            &payload_json,
            &state.tracker,
            replace.unwrap_or(false),
        )?
    };
    if let Some(mobile) = app.try_state::<MobileServerState>() {
        mobile.broadcast_external_change(&shard);
    }
    Ok(res)
}

/// 快捷记录浮窗原子追加单条待办或灵感（后端持统一写锁读盘前插，避免多窗口整片覆写）
#[tauri::command]
fn append_quick_capture_item_cmd(
    app: AppHandle,
    shard: String,
    item_json: String,
    state: State<'_, AppRuntime>,
) -> Result<SaveResult, String> {
    let dir = current_data_dir(&state);
    let res = {
        let _guard = state.shard_lock.lock().unwrap();
        append_shard_item(&dir, &shard, &item_json, &state.tracker)?
    };
    let kind = if shard == "notes" { "note" } else { "task" };
    let _ = app.emit_to("main", "workspace://quick-capture-saved", kind.to_string());
    if let Some(mobile) = app.try_state::<MobileServerState>() {
        mobile.broadcast_external_change(&shard);
    }
    Ok(res)
}

#[tauri::command]
fn export_markdown_report_cmd(
    week_key: String,
    content: String,
    state: State<'_, AppRuntime>,
) -> Result<String, String> {
    let dir = current_data_dir(&state);
    export_markdown_report(&dir, &week_key, &content)
}

#[tauri::command]
fn list_snapshots_cmd(state: State<'_, AppRuntime>) -> Vec<SnapshotInfo> {
    let dir = current_data_dir(&state);
    list_snapshots(&dir)
}

#[tauri::command]
fn restore_snapshot_cmd(
    app: AppHandle,
    date_key: String,
    state: State<'_, AppRuntime>,
) -> Result<WorkspaceBundle, String> {
    let dir = current_data_dir(&state);
    close_all_sticky_windows(&app, Some(&dir), Some(&state.tracker));
    let bundle = {
        let _guard = state.shard_lock.lock().unwrap();
        restore_snapshot(&dir, &date_key, &state.tracker)?
    };
    if let Some(mobile) = app.try_state::<MobileServerState>() {
        mobile.broadcast_external_change("workspace");
    }
    Ok(bundle)
}

#[tauri::command]
fn update_tray_badge_cmd(
    app: AppHandle,
    open_today: usize,
    overdue: usize,
    lang: Option<String>,
) {
    update_tray_badge(&app, open_today, overdue, lang.as_deref().unwrap_or("zh"));
}

// ================= QUICK CAPTURE COMMANDS =================

#[tauri::command]
async fn toggle_quick_capture_cmd(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || toggle_quick_capture_window(&app))
        .await
        .map_err(|e| format!("Failed to schedule quick-capture toggle: {e}"))?
}

#[tauri::command]
fn hide_quick_capture_cmd(app: AppHandle) -> Result<(), String> {
    hide_quick_capture_window(&app)
}

fn read_shortcuts_spec(cfg: &AppConfig) -> GlobalShortcutsSpec {
    GlobalShortcutsSpec {
        quick_capture: (cfg.quick_capture_shortcut.clone(), cfg.quick_capture_enabled),
        sticky: (cfg.sticky_shortcut.clone(), cfg.sticky_shortcut_enabled),
        clipboard: (cfg.clipboard_shortcut.clone(), cfg.clipboard_enabled),
        screenshot: (cfg.screenshot_shortcut.clone(), cfg.screenshot_enabled),
    }
}

pub fn trigger_clipboard_from_shortcut(app: &AppHandle) {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(cb) = app_handle.try_state::<Arc<ClipboardRuntime>>() {
            if let Err(err) = cb.toggle_window(&app_handle) {
                eprintln!("[Anchor] Failed to toggle clipboard clothesline: {err}");
            }
        }
    });
}

pub fn trigger_screenshot_from_shortcut(app: &AppHandle) {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(err) = start_screenshot_blocking(&app_handle) {
            eprintln!("[Anchor] Failed to start area screenshot: {err}");
        }
    });
}

pub fn close_all_screen_pins_from_tray(app: &AppHandle) {
    close_all_pin_windows(app);
}

// ================= SCREENSHOT & SCREEN PIN COMMANDS =================

#[tauri::command]
async fn start_screenshot_cmd(
    app: AppHandle,
) -> Result<Option<ScreenshotMonitorSession>, String> {
    tauri::async_runtime::spawn_blocking(move || start_screenshot_blocking(&app))
        .await
        .map_err(|e| format!("Failed to schedule screenshot start: {e}"))?
}

#[tauri::command]
fn get_screenshot_session_cmd(
    ss: State<'_, Arc<ScreenshotRuntime>>,
) -> Option<ScreenshotMonitorSession> {
    ss.get_session()
}

#[tauri::command]
fn read_screenshot_frame_cmd(
    session_id: String,
    ss: State<'_, Arc<ScreenshotRuntime>>,
) -> Result<tauri::ipc::Response, String> {
    let bytes = ss.read_frame_rgba(&session_id)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn reveal_screenshot_overlay_cmd(app: AppHandle, session_id: String) -> Result<(), String> {
    reveal_screenshot_overlay(&app, &session_id)
}

#[tauri::command]
fn cancel_screenshot_cmd(app: AppHandle) {
    hide_screenshot_overlay(&app, true);
}

#[tauri::command]
fn complete_screenshot_copy_cmd(
    app: AppHandle,
    png_base64: String,
    _width: u32,
    _height: u32,
) -> Result<(), String> {
    let bytes = decode_base64(&png_base64)?;
    complete_screenshot_copy(&app, &bytes)
}

#[tauri::command]
fn copy_screenshot_color_cmd(app: AppHandle, hex_color: String) -> Result<(), String> {
    copy_screenshot_color(&app, &hex_color)
}

#[tauri::command]
async fn save_screenshot_file_cmd(
    app: AppHandle,
    png_base64: String,
) -> Result<Option<String>, String> {
    let bytes = decode_base64(&png_base64)?;
    tauri::async_runtime::spawn_blocking(move || save_screenshot_file_blocking(&app, &bytes))
        .await
        .map_err(|e| format!("Failed to save screenshot file: {e}"))?
}

#[tauri::command]
async fn pin_screenshot_cmd(
    app: AppHandle,
    png_base64: String,
    width: u32,
    height: u32,
    rect: LogicalRect,
) -> Result<ScreenPinMeta, String> {
    let bytes = decode_base64(&png_base64)?;
    tauri::async_runtime::spawn_blocking(move || {
        pin_screenshot_blocking(&app, &bytes, width, height, rect)
    })
    .await
    .map_err(|e| format!("Failed to pin screenshot: {e}"))?
}

#[tauri::command]
async fn pin_clipboard_image_cmd(
    app: AppHandle,
    item_id: String,
) -> Result<ScreenPinMeta, String> {
    tauri::async_runtime::spawn_blocking(move || pin_clipboard_image_blocking(&app, &item_id))
        .await
        .map_err(|e| format!("Failed to pin clipboard image: {e}"))?
}

#[tauri::command]
fn read_pin_image_cmd(
    pin_id: String,
    ss: State<'_, Arc<ScreenshotRuntime>>,
) -> Result<tauri::ipc::Response, String> {
    let bytes = ss.read_pin_bytes(&pin_id)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn get_pin_meta_cmd(
    pin_id: String,
    ss: State<'_, Arc<ScreenshotRuntime>>,
) -> Option<ScreenPinMeta> {
    ss.get_pin_meta(&pin_id)
}

#[tauri::command]
fn set_pin_opacity_cmd(app: AppHandle, pin_id: String, opacity: f64) -> Result<f64, String> {
    set_pin_opacity(&app, &pin_id, opacity)
}

#[tauri::command]
fn close_pin_window_cmd(app: AppHandle, pin_id: String) -> Result<(), String> {
    close_pin_window(&app, &pin_id)
}

#[tauri::command]
fn close_all_pin_windows_cmd(app: AppHandle) {
    close_all_pin_windows(&app);
}

#[tauri::command]
fn copy_pin_image_cmd(app: AppHandle, pin_id: String) -> Result<(), String> {
    copy_pin_image(&app, &pin_id)
}

#[tauri::command]
async fn save_pin_image_cmd(app: AppHandle, pin_id: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || save_pin_image_blocking(&app, &pin_id))
        .await
        .map_err(|e| format!("Failed to save pin image: {e}"))?
}

// ================= CLIPBOARD CLOTHESLINE & PERMISSION COMMANDS =================

#[tauri::command]
async fn toggle_clipboard_window_cmd(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cb = app
            .try_state::<Arc<ClipboardRuntime>>()
            .ok_or_else(|| "Clipboard runtime not initialized".to_string())?;
        cb.toggle_window(&app)
    })
    .await
    .map_err(|e| format!("Failed to schedule clipboard clothesline toggle: {e}"))?
}

#[tauri::command]
fn hide_clipboard_window_cmd(
    app: AppHandle,
    cb: State<'_, Arc<ClipboardRuntime>>,
) -> Result<(), String> {
    cb.set_blur_hide_suppressed(false);
    hide_clothesline_window(&app)
}

#[tauri::command]
fn set_clipboard_blur_suppressed_cmd(
    suppressed: bool,
    cb: State<'_, Arc<ClipboardRuntime>>,
) {
    cb.set_blur_hide_suppressed(suppressed);
}

#[tauri::command]
fn list_clipboard_items_cmd(cb: State<'_, Arc<ClipboardRuntime>>) -> Vec<ClipboardItem> {
    cb.list_items()
}

#[tauri::command]
fn read_clipboard_asset_cmd(
    rel_path: String,
    cb: State<'_, Arc<ClipboardRuntime>>,
) -> Result<tauri::ipc::Response, String> {
    let bytes = cb.read_asset_bytes(&rel_path)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn paste_clipboard_item_cmd(
    app: AppHandle,
    id: String,
) -> Result<PasteClipboardResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cb = app
            .try_state::<Arc<ClipboardRuntime>>()
            .ok_or_else(|| "Clipboard runtime not initialized".to_string())?;
        cb.paste_item_blocking(&app, &id)
    })
    .await
    .map_err(|e| format!("Failed to paste clipboard item: {e}"))?
}

#[tauri::command]
fn copy_clipboard_item_cmd(
    app: AppHandle,
    id: String,
    cb: State<'_, Arc<ClipboardRuntime>>,
) -> Result<ClipboardItem, String> {
    cb.copy_item_to_os_clipboard(&app, &id)
}

#[tauri::command]
fn toggle_clipboard_favorite_cmd(
    app: AppHandle,
    id: String,
    cb: State<'_, Arc<ClipboardRuntime>>,
) -> Result<ClipboardItem, String> {
    cb.toggle_favorite(&app, &id)
}

#[tauri::command]
fn rename_clipboard_item_cmd(
    app: AppHandle,
    id: String,
    title: Option<String>,
    cb: State<'_, Arc<ClipboardRuntime>>,
) -> Result<ClipboardItem, String> {
    cb.rename_item(&app, &id, title)
}

#[tauri::command]
fn delete_clipboard_item_cmd(
    app: AppHandle,
    id: String,
    cb: State<'_, Arc<ClipboardRuntime>>,
) -> Result<bool, String> {
    cb.delete_item(&app, &id)
}

#[tauri::command]
fn clear_clipboard_history_cmd(
    app: AppHandle,
    include_favorites: bool,
    cb: State<'_, Arc<ClipboardRuntime>>,
) -> Result<usize, String> {
    cb.clear_history(&app, include_favorites)
}

#[tauri::command]
fn set_clipboard_paused_cmd(
    app: AppHandle,
    paused: bool,
    cb: State<'_, Arc<ClipboardRuntime>>,
) -> bool {
    cb.set_paused(&app, paused)
}

#[tauri::command]
fn get_clipboard_stats_cmd(cb: State<'_, Arc<ClipboardRuntime>>) -> ClipboardStats {
    cb.stats()
}

#[tauri::command]
fn open_clipboard_cache_dir_cmd(
    app: AppHandle,
    cb: State<'_, Arc<ClipboardRuntime>>,
) -> Result<(), String> {
    let dir = cb.cache_dir();
    let _ = std::fs::create_dir_all(&dir);
    app.opener()
        .open_path(dir.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| format!("无法打开剪贴板缓存目录：{e}"))
}

#[tauri::command]
fn check_macos_permissions_cmd() -> MacosPermissionsStatus {
    permissions::get_permissions_status()
}

#[tauri::command]
fn request_macos_permission_cmd(kind: String) -> Result<bool, String> {
    match kind.as_str() {
        "screen" | "screenRecording" => Ok(permissions::request_screen_recording_permission()),
        "accessibility" => Ok(permissions::request_accessibility_permission()),
        other => Err(format!("Unknown permission kind: {other}")),
    }
}

#[tauri::command]
fn open_macos_privacy_settings_cmd(app: AppHandle, kind: String) -> Result<(), String> {
    permissions::open_privacy_settings(&app, &kind)
}

#[tauri::command]
fn reset_macos_permission_cmd(kind: String) -> Result<(), String> {
    permissions::reset_macos_permission(&kind)
}

#[tauri::command]
fn update_quick_capture_shortcut_cmd(
    app: AppHandle,
    shortcut: String,
    enabled: bool,
    state: State<'_, AppRuntime>,
) -> Result<AppConfig, String> {
    let trimmed = shortcut.trim().to_string();
    let prev = {
        let guard = state.config.lock().unwrap();
        read_shortcuts_spec(&guard)
    };
    let mut next = prev.clone();
    next.quick_capture = (trimmed.clone(), enabled);

    sync_all_global_shortcuts(&app, &prev, &next)?;

    let mut guard = state.config.lock().unwrap();
    guard.quick_capture_shortcut = trimmed;
    guard.quick_capture_enabled = enabled;
    save_app_config(&state.config_path, &guard)?;
    Ok(guard.clone())
}

#[tauri::command]
fn update_sticky_shortcut_cmd(
    app: AppHandle,
    shortcut: String,
    enabled: bool,
    state: State<'_, AppRuntime>,
) -> Result<AppConfig, String> {
    let trimmed = shortcut.trim().to_string();
    let prev = {
        let guard = state.config.lock().unwrap();
        read_shortcuts_spec(&guard)
    };
    let mut next = prev.clone();
    next.sticky = (trimmed.clone(), enabled);

    sync_all_global_shortcuts(&app, &prev, &next)?;

    let mut guard = state.config.lock().unwrap();
    guard.sticky_shortcut = trimmed;
    guard.sticky_shortcut_enabled = enabled;
    save_app_config(&state.config_path, &guard)?;
    Ok(guard.clone())
}

#[tauri::command]
fn update_clipboard_shortcut_cmd(
    app: AppHandle,
    shortcut: String,
    enabled: bool,
    state: State<'_, AppRuntime>,
) -> Result<AppConfig, String> {
    let trimmed = shortcut.trim().to_string();
    let prev = {
        let guard = state.config.lock().unwrap();
        read_shortcuts_spec(&guard)
    };
    let mut next = prev.clone();
    next.clipboard = (trimmed.clone(), enabled);

    sync_all_global_shortcuts(&app, &prev, &next)?;

    let mut guard = state.config.lock().unwrap();
    guard.clipboard_shortcut = trimmed;
    guard.clipboard_enabled = enabled;
    save_app_config(&state.config_path, &guard)?;
    // 同步剪贴板运行态策略，确保关闭总开关后后台监听线程立即停止采集
    if let Some(cb) = app.try_state::<Arc<ClipboardRuntime>>() {
        cb.sync_policy(
            &app,
            ClipboardPolicy {
                enabled: guard.clipboard_enabled,
                retention: guard.clipboard_retention.clone(),
                max_size_mb: guard.clipboard_max_size_mb,
                ignored_apps: guard.clipboard_ignored_apps.clone(),
            },
        );
    }
    Ok(guard.clone())
}

#[tauri::command]
fn update_screenshot_shortcut_cmd(
    app: AppHandle,
    shortcut: String,
    enabled: bool,
    state: State<'_, AppRuntime>,
) -> Result<AppConfig, String> {
    let trimmed = shortcut.trim().to_string();
    let prev = {
        let guard = state.config.lock().unwrap();
        read_shortcuts_spec(&guard)
    };
    let mut next = prev.clone();
    next.screenshot = (trimmed.clone(), enabled);

    sync_all_global_shortcuts(&app, &prev, &next)?;

    let mut guard = state.config.lock().unwrap();
    guard.screenshot_shortcut = trimmed;
    guard.screenshot_enabled = enabled;
    save_app_config(&state.config_path, &guard)?;
    Ok(guard.clone())
}

#[tauri::command]
fn notify_quick_capture_saved_cmd(app: AppHandle, kind: String) -> Result<(), String> {
    let _ = app.emit_to("main", "workspace://quick-capture-saved", kind.clone());
    if let Some(mobile) = app.try_state::<MobileServerState>() {
        let evt = if kind == "note" { "notes" } else { "tasks" };
        mobile.broadcast_external_change(evt);
    }
    Ok(())
}

// ================= SCREENSHOT OCR & LOCAL TRANSLATION COMMANDS =================

#[tauri::command]
async fn ocr_screenshot_region_cmd(
    app: AppHandle,
    session_id: String,
    rect: LogicalRect,
    preferred_lang: Option<String>,
) -> Result<OcrResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ss = app
            .try_state::<Arc<ScreenshotRuntime>>()
            .ok_or_else(|| "ScreenshotRuntime not initialized".to_string())?;
        ocr_screenshot_region_blocking(&ss, &session_id, &rect, preferred_lang.as_deref())
    })
    .await
    .map_err(|e| format!("OCR 识别任务中断：{e}"))?
}

#[tauri::command]
fn copy_screenshot_text_cmd(app: AppHandle, text: String) -> Result<(), String> {
    copy_screenshot_text(&app, &text)
}

#[tauri::command]
fn get_translation_engine_info_cmd(
    tr: State<'_, Arc<TranslateRuntime>>,
) -> TranslationEngineInfo {
    tr.engine_info()
}

#[tauri::command]
async fn list_translation_lang_packs_cmd(
    app: AppHandle,
) -> Result<Vec<TranslationLangPackStatus>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let tr = app
            .try_state::<Arc<TranslateRuntime>>()
            .ok_or_else(|| "TranslateRuntime not initialized".to_string())?;
        Ok(tr.list_lang_packs())
    })
    .await
    .map_err(|e| format!("读取本地翻译语言包失败：{e}"))?
}

#[tauri::command]
async fn translate_texts_native_cmd(
    app: AppHandle,
    source_lang: String,
    target_lang: String,
    texts: Vec<String>,
) -> Result<NativeTranslateResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let tr = app
            .try_state::<Arc<TranslateRuntime>>()
            .ok_or_else(|| "TranslateRuntime not initialized".to_string())?;
        tr.translate_texts_native(&source_lang, &target_lang, &texts)
    })
    .await
    .map_err(|e| format!("原生离线翻译任务异常：{e}"))?
}

#[tauri::command]
async fn request_macos_translation_download_cmd(
    app: AppHandle,
    source_lang: String,
    target_lang: String,
    dismiss_overlay: Option<bool>,
) -> Result<MacosDownloadResult, String> {
    if dismiss_overlay.unwrap_or(false) {
        hide_screenshot_overlay(&app, true);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let tr = app
            .try_state::<Arc<TranslateRuntime>>()
            .ok_or_else(|| "TranslateRuntime not initialized".to_string())?;
        tr.request_macos_download(&source_lang, &target_lang)
    })
    .await
    .map_err(|e| format!("唤起 macOS 翻译语言包下载失败：{e}"))?
}

#[tauri::command]
fn resolve_local_translation_route_cmd(
    source_lang: String,
    target_lang: String,
    tr: State<'_, Arc<TranslateRuntime>>,
) -> LocalRouteCheckResult {
    tr.resolve_local_route(&source_lang, &target_lang)
}

#[tauri::command]
async fn download_translation_lang_pack_cmd(
    app: AppHandle,
    lang: String,
) -> Result<TranslationLangPackStatus, String> {
    let tr = app
        .try_state::<Arc<TranslateRuntime>>()
        .ok_or_else(|| "TranslateRuntime not initialized".to_string())?
        .inner()
        .clone();
    tr.download_lang_pack(&app, lang).await
}

#[tauri::command]
fn cancel_translation_download_cmd(
    lang: String,
    tr: State<'_, Arc<TranslateRuntime>>,
) {
    tr.cancel_download(&lang);
}

/// 删除本地翻译语言包并向所有窗口广播缓存驱逐事件（通知截图窗口清理工作线程模型缓存）
#[tauri::command]
fn delete_translation_lang_pack_cmd(
    app: AppHandle,
    lang: String,
    tr: State<'_, Arc<TranslateRuntime>>,
) -> Result<(), String> {
    tr.delete_lang_pack(&lang)?;
    let _ = app.emit("translate://pack-changed", lang);
    Ok(())
}

#[tauri::command]
fn read_translation_asset_cmd(
    rel_path: String,
    tr: State<'_, Arc<TranslateRuntime>>,
) -> Result<tauri::ipc::Response, String> {
    let bytes = tr.read_asset_bytes(&rel_path)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn open_os_language_settings_cmd(
    app: AppHandle,
    kind: String,
    dismiss_overlay: Option<bool>,
) -> Result<(), String> {
    if dismiss_overlay.unwrap_or(false) {
        hide_screenshot_overlay(&app, true);
    }
    open_os_language_settings(&kind)
}

#[tauri::command]
fn open_translate_cache_dir_cmd(
    app: AppHandle,
    tr: State<'_, Arc<TranslateRuntime>>,
) -> Result<(), String> {
    let dir = tr.engine_info().cache_dir;
    let _ = std::fs::create_dir_all(&dir);
    app.opener()
        .open_path(dir, None::<&str>)
        .map_err(|e| format!("无法打开本地翻译语言包缓存目录：{e}"))
}

// ================= KNOWLEDGE BASE / DOCS COMMANDS =================

#[tauri::command]
fn list_docs_tree_cmd(state: State<'_, AppRuntime>) -> Result<Vec<DocEntry>, String> {
    let dir = current_data_dir(&state);
    list_docs_tree(&dir)
}

#[tauri::command]
fn read_doc_file_cmd(
    rel_path: String,
    state: State<'_, AppRuntime>,
) -> Result<DocFileContent, String> {
    let dir = current_data_dir(&state);
    read_doc_file(&dir, &rel_path)
}

#[tauri::command]
fn write_doc_file_cmd(
    app: AppHandle,
    rel_path: String,
    content: String,
    state: State<'_, AppRuntime>,
) -> Result<DocFileContent, String> {
    let dir = current_data_dir(&state);
    let saved = {
        let _guard = state.shard_lock.lock().unwrap();
        write_doc_file(&dir, &rel_path, &content, &state.tracker)?
    };
    if let Some(mobile) = app.try_state::<MobileServerState>() {
        mobile.broadcast_external_change("docs");
    }
    Ok(saved)
}

#[tauri::command]
fn create_doc_folder_cmd(
    app: AppHandle,
    rel_path: String,
    state: State<'_, AppRuntime>,
) -> Result<DocEntry, String> {
    let dir = current_data_dir(&state);
    let entry = {
        let _guard = state.shard_lock.lock().unwrap();
        create_doc_folder(&dir, &rel_path, &state.tracker)?
    };
    if let Some(mobile) = app.try_state::<MobileServerState>() {
        mobile.broadcast_external_change("docs");
    }
    Ok(entry)
}

#[tauri::command]
fn rename_doc_entry_cmd(
    app: AppHandle,
    old_rel_path: String,
    new_rel_path: String,
    state: State<'_, AppRuntime>,
) -> Result<String, String> {
    let dir = current_data_dir(&state);
    let renamed = {
        let _guard = state.shard_lock.lock().unwrap();
        rename_doc_entry(&dir, &old_rel_path, &new_rel_path, &state.tracker)?
    };
    if let Some(mobile) = app.try_state::<MobileServerState>() {
        mobile.broadcast_external_change("docs");
    }
    Ok(renamed)
}

#[tauri::command]
fn delete_doc_entry_cmd(
    app: AppHandle,
    rel_path: String,
    state: State<'_, AppRuntime>,
) -> Result<(), String> {
    let dir = current_data_dir(&state);
    {
        let _guard = state.shard_lock.lock().unwrap();
        delete_doc_entry(&dir, &rel_path, &state.tracker)?;
    }
    if let Some(mobile) = app.try_state::<MobileServerState>() {
        mobile.broadcast_external_change("docs");
    }
    Ok(())
}

#[tauri::command]
async fn import_md_files_cmd(
    app: AppHandle,
    target_dir_rel_path: String,
    state: State<'_, AppRuntime>,
) -> Result<Vec<DocEntry>, String> {
    let picked = app
        .dialog()
        .file()
        .add_filter("Markdown", &["md", "markdown"])
        .blocking_pick_files();
    let Some(files) = picked else {
        return Ok(vec![]);
    };
    let dir = current_data_dir(&state);
    let mut imported = Vec::new();
    for fp in files {
        let src = PathBuf::from(fp.to_string());
        if let Ok(entry) = import_md_file_into_dir(&dir, &src, &target_dir_rel_path, &state.tracker)
        {
            imported.push(entry);
        }
    }
    Ok(imported)
}

#[tauri::command]
async fn import_md_folder_cmd(
    app: AppHandle,
    target_dir_rel_path: String,
    state: State<'_, AppRuntime>,
) -> Result<Option<FolderImportResult>, String> {
    let picked = app.dialog().file().blocking_pick_folder();
    let Some(folder) = picked else {
        return Ok(None);
    };
    let dir = current_data_dir(&state);
    let src = PathBuf::from(folder.to_string());
    let res = import_md_folder_into_dir(&dir, &src, &target_dir_rel_path, &state.tracker)?;
    Ok(Some(res))
}

#[tauri::command]
fn import_doc_paths_cmd(
    app: AppHandle,
    paths: Vec<String>,
    target_dir_rel_path: String,
    state: State<'_, AppRuntime>,
) -> Result<PathsImportResult, String> {
    let dir = current_data_dir(&state);
    let sources: Vec<PathBuf> = paths
        .into_iter()
        .map(|p| PathBuf::from(p.trim()))
        .filter(|p| !p.as_os_str().is_empty())
        .collect();
    let res = {
        let _guard = state.shard_lock.lock().unwrap();
        import_doc_paths_into_dir(&dir, &sources, &target_dir_rel_path, &state.tracker)?
    };
    if !res.imported_docs.is_empty() {
        if let Some(mobile) = app.try_state::<MobileServerState>() {
            mobile.broadcast_external_change("docs");
        }
    }
    Ok(res)
}

#[tauri::command]
async fn export_doc_file_cmd(
    app: AppHandle,
    rel_path: String,
    state: State<'_, AppRuntime>,
) -> Result<Option<String>, String> {
    let dir = current_data_dir(&state);
    let file = read_doc_file(&dir, &rel_path)?;
    let default_name = file
        .rel_path
        .rsplit('/')
        .next()
        .unwrap_or("document.md")
        .to_string();
    let picked = app
        .dialog()
        .file()
        .set_file_name(&default_name)
        .add_filter("Markdown", &["md"])
        .blocking_save_file();
    let Some(dest) = picked else {
        return Ok(None);
    };
    let dest_path = PathBuf::from(dest.to_string());
    storage::atomic_write_text(&dest_path, &file.content)?;
    Ok(Some(dest_path.to_string_lossy().to_string()))
}

#[tauri::command]
async fn export_doc_pdf_cmd(
    app: AppHandle,
    default_name: String,
    html: String,
) -> Result<Option<String>, String> {
    let trimmed = default_name.trim();
    let pdf_name = if trimmed.is_empty() {
        "document.pdf".to_string()
    } else if trimmed.to_lowercase().ends_with(".pdf") {
        trimmed.to_string()
    } else {
        format!("{trimmed}.pdf")
    };
    let picked = app
        .dialog()
        .file()
        .set_file_name(&pdf_name)
        .add_filter("PDF", &["pdf"])
        .blocking_save_file();
    let Some(dest) = picked else {
        return Ok(None);
    };
    let mut dest_path = PathBuf::from(dest.to_string());
    if dest_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| !e.eq_ignore_ascii_case("pdf"))
        .unwrap_or(true)
    {
        dest_path.set_extension("pdf");
    }
    pdf_export::export_html_to_pdf(&app, &html, &dest_path).await?;
    Ok(Some(dest_path.to_string_lossy().to_string()))
}

#[tauri::command]
fn reveal_doc_entry_cmd(
    app: AppHandle,
    rel_path: String,
    state: State<'_, AppRuntime>,
) -> Result<(), String> {
    let dir = current_data_dir(&state);
    let (_, full) = resolve_doc_path(&dir, &rel_path)?;
    if !full.exists() {
        return Err("文件或文件夹不存在".to_string());
    }
    app.opener()
        .reveal_item_in_dir(full.to_string_lossy().as_ref())
        .map_err(|e| format!("无法在系统中定位文件: {e}"))
}

#[tauri::command]
fn search_docs_cmd(
    query: String,
    state: State<'_, AppRuntime>,
) -> Result<Vec<DocSearchHit>, String> {
    let dir = current_data_dir(&state);
    search_docs(&dir, &query, 20)
}

// ================= ATTACHMENT COMMANDS =================

#[tauri::command]
async fn pick_attachment_files_cmd(app: AppHandle, images_only: bool) -> Vec<String> {
    let mut dialog = app.dialog().file();
    if images_only {
        dialog = dialog.add_filter(
            "Images",
            &["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg", "heic"],
        );
    }
    match dialog.blocking_pick_files() {
        Some(files) => files.into_iter().map(|f| f.to_string()).collect(),
        None => vec![],
    }
}

#[tauri::command]
fn import_attachment_file_cmd(
    source_path: String,
    state: State<'_, AppRuntime>,
) -> Result<StoredAttachmentMeta, String> {
    let dir = current_data_dir(&state);
    import_attachment_file(&dir, &PathBuf::from(source_path))
}

#[tauri::command]
fn save_attachment_bytes_cmd(
    file_name: String,
    mime_type: String,
    bytes: Vec<u8>,
    state: State<'_, AppRuntime>,
) -> Result<StoredAttachmentMeta, String> {
    let dir = current_data_dir(&state);
    save_attachment_bytes(&dir, &file_name, &mime_type, &bytes)
}

#[tauri::command]
fn read_attachment_data_url_cmd(
    rel_path: String,
    state: State<'_, AppRuntime>,
) -> Result<String, String> {
    let dir = current_data_dir(&state);
    read_attachment_data_url(&dir, &rel_path)
}

#[tauri::command]
fn open_attachment_cmd(
    app: AppHandle,
    rel_path: String,
    state: State<'_, AppRuntime>,
) -> Result<(), String> {
    let dir = current_data_dir(&state);
    let full = resolve_attachment_path(&dir, &rel_path)?;
    if !full.is_file() {
        return Err("Attachment file not found on disk".to_string());
    }
    app.opener()
        .open_path(full.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| format!("Failed to open attachment: {e}"))
}

#[tauri::command]
fn reveal_attachment_cmd(
    app: AppHandle,
    rel_path: String,
    state: State<'_, AppRuntime>,
) -> Result<(), String> {
    let dir = current_data_dir(&state);
    let full = resolve_attachment_path(&dir, &rel_path)?;
    if !full.is_file() {
        return Err("Attachment file not found on disk".to_string());
    }
    app.opener()
        .reveal_item_in_dir(full)
        .map_err(|e| format!("Failed to reveal attachment: {e}"))
}

#[tauri::command]
fn open_external_url_cmd(app: AppHandle, url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("http://") || trimmed.starts_with("https://")) {
        return Err("Only http:// and https:// URLs are supported".to_string());
    }
    app.opener()
        .open_url(trimmed.to_string(), None::<&str>)
        .map_err(|e| format!("Failed to open URL: {e}"))
}

/// 删除未再被知识库引用的附件物理文件（持统一写锁校验，避免与写盘竞态）
#[tauri::command]
fn delete_attachment_file_cmd(
    rel_path: String,
    state: State<'_, AppRuntime>,
) -> Result<(), String> {
    let dir = current_data_dir(&state);
    let _guard = state.shard_lock.lock().unwrap();
    delete_attachment_file(&dir, &rel_path)
}

#[tauri::command]
fn cleanup_orphan_attachments_cmd(
    state: State<'_, AppRuntime>,
) -> Result<OrphanCleanupResult, String> {
    let dir = current_data_dir(&state);
    cleanup_orphan_attachments(&dir)
}

#[tauri::command]
fn try_import_local_path_cmd(
    raw_path: String,
    state: State<'_, AppRuntime>,
) -> Result<Option<StoredAttachmentMeta>, String> {
    let dir = current_data_dir(&state);
    try_import_local_path(&dir, &raw_path)
}

// ================= GIT SYNC COMMANDS =================

#[tauri::command]
fn git_status_cmd(state: State<'_, AppRuntime>) -> GitStatus {
    let dir = current_data_dir(&state);
    get_git_status(&dir)
}

#[tauri::command]
async fn git_test_connection_cmd(
    remote_url: String,
    auth: GitAuth,
) -> GitConnectionResult {
    git_test_connection(&remote_url, &auth)
}

#[tauri::command]
fn git_init_bind_cmd(
    remote_url: String,
    branch: String,
    state: State<'_, AppRuntime>,
) -> Result<GitStatus, String> {
    ensure_git_mode(&state)?;
    let dir = current_data_dir(&state);
    let st = git_init_bind(&dir, &remote_url, &branch)?;
    {
        let mut cfg = state.config.lock().unwrap();
        cfg.git_remote_url = remote_url.trim().to_string();
        cfg.git_branch = st.branch.clone();
        let _ = save_app_config(&state.config_path, &cfg);
    }
    Ok(st)
}

#[tauri::command]
async fn git_clone_into_dir_cmd(
    app: AppHandle,
    remote_url: String,
    target_dir: String,
    branch: String,
    auth: GitAuth,
    state: State<'_, AppRuntime>,
    watcher_state: State<'_, WatcherState>,
) -> Result<WorkspaceBundle, String> {
    let prev_dir = current_data_dir(&state);
    let target = PathBuf::from(target_dir.trim());
    let st = git_clone_into_dir(&remote_url, &target, &branch, &auth)?;
    {
        let mut cfg = state.config.lock().unwrap();
        let target_str = target.to_string_lossy().to_string();
        cfg.storage_mode = "git".to_string();
        cfg.git_data_dir = target_str.clone();
        if cfg.local_data_dir == target_str {
            cfg.local_data_dir = derive_sibling_dir(&target, "Anchor-Local")
                .to_string_lossy()
                .to_string();
        }
        cfg.data_dir = target_str;
        cfg.git_remote_url = remote_url.trim().to_string();
        cfg.git_branch = st.branch;
        cfg.git_auth_mode = auth.mode;
        cfg.git_username = auth.username;
        cfg.git_token = auth.token;
        save_app_config(&state.config_path, &cfg)?;
    }
    if let Ok(mut w_guard) = watcher_state.0.lock() {
        *w_guard = start_watcher(app.clone(), target.clone(), state.tracker.clone()).ok();
    }
    close_all_sticky_windows(&app, Some(&prev_dir), Some(&state.tracker));
    if let Some(mobile) = app.try_state::<MobileServerState>() {
        mobile.broadcast_external_change("workspace-switched");
    }
    load_workspace(&target)
}

#[tauri::command]
async fn git_pull_prepare_cmd(
    app: AppHandle,
    state: State<'_, AppRuntime>,
) -> Result<GitPullResult, String> {
    ensure_git_mode(&state)?;
    let dir = current_data_dir(&state);
    let (branch, auth) = current_git_auth(&state);
    let res = git_pull_prepare(&dir, &branch, &auth, &state.tracker)?;
    // 拉取更新或变基冲突恢复文档后，主动通知主窗知识库与移动端刷新目录树和最新内容
    if res.outcome == "updated" || res.outcome == "semantic_merge" {
        let _ = app.emit_to("main", "workspace://docs-external-change", ());
        if let Some(mobile) = app.try_state::<MobileServerState>() {
            mobile.broadcast_external_change("docs");
            mobile.broadcast_external_change("workspace-synced");
        }
    }
    Ok(res)
}

#[tauri::command]
async fn git_commit_and_push_cmd(
    message: Option<String>,
    state: State<'_, AppRuntime>,
) -> Result<GitPushResult, String> {
    ensure_git_mode(&state)?;
    let dir = current_data_dir(&state);
    let (branch, auth) = current_git_auth(&state);
    let res = git_commit_and_push(&dir, &branch, message.as_deref(), &auth)?;
    {
        let mut cfg = state.config.lock().unwrap();
        cfg.git_last_sync_at = Some(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64,
        );
        let _ = save_app_config(&state.config_path, &cfg);
    }
    Ok(res)
}

pub fn create_and_open_sticky_from_tray(app: &AppHandle) {
    // Offload off the main/event-loop thread so Windows WebView2 never deadlocks on
    // `WebviewWindowBuilder::build()` when invoked from tray menus or global shortcuts.
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(err) = open_new_draft_sticky_window(&app_handle, Some("yellow"), None) {
            eprintln!("[Anchor] Failed to create sticky window from tray/shortcut: {err}");
        }
    });
}

#[tauri::command]
async fn open_new_draft_sticky_cmd(
    app: AppHandle,
    color: Option<String>,
    offset_from_id: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        open_new_draft_sticky_window(&app, color.as_deref(), offset_from_id.as_deref())
    })
    .await
    .map_err(|e| format!("Failed to schedule sticky window creation: {e}"))?
}

#[tauri::command]
fn upsert_sticky_cmd(
    app: AppHandle,
    sticky_json: String,
    state: State<'_, AppRuntime>,
    sticky_state: State<'_, StickyState>,
) -> Result<serde_json::Value, String> {
    let incoming: serde_json::Value = serde_json::from_str(&sticky_json)
        .map_err(|e| format!("Invalid sticky JSON payload: {e}"))?;
    let dir = current_data_dir(&state);
    let stored = {
        let _guard = sticky_state.shard_lock.lock().unwrap();
        upsert_sticky_in_file(&dir, incoming, &state.tracker)?
    };

    if let Some(id) = stored.get("id").and_then(|v| v.as_str()) {
        let deleted = stored.get("deletedAt").is_some_and(|v| !v.is_null());
        if deleted {
            let _ = close_sticky_window(&app, id, Some(&dir), Some(&state.tracker));
            sticky_state.remove_bounds(id);
        } else if let Some(pinned) = stored.get("pinned").and_then(|v| v.as_bool()) {
            let _ = apply_sticky_pinned(&app, id, pinned);
        }
    }

    let _ = app.emit("workspace://stickies-changed", stored.clone());
    Ok(stored)
}

#[tauri::command]
async fn open_sticky_window_cmd(
    app: AppHandle,
    sticky_id: String,
    offset_from_id: Option<String>,
    state: State<'_, AppRuntime>,
    sticky_state: State<'_, StickyState>,
) -> Result<StickyBounds, String> {
    let dir = current_data_dir(&state);
    let pinned = {
        let _guard = sticky_state.shard_lock.lock().unwrap();
        find_sticky_in_file(&dir, &sticky_id)
            .and_then(|v| v.get("pinned").and_then(|p| p.as_bool()))
            .unwrap_or(true)
    };
    tauri::async_runtime::spawn_blocking(move || {
        open_sticky_window(&app, &sticky_id, pinned, offset_from_id.as_deref(), true)
    })
    .await
    .map_err(|e| format!("Failed to schedule sticky window open: {e}"))?
}

#[tauri::command]
fn close_sticky_window_cmd(
    app: AppHandle,
    sticky_id: String,
    state: State<'_, AppRuntime>,
) -> Result<(), String> {
    let dir = current_data_dir(&state);
    close_sticky_window(&app, &sticky_id, Some(&dir), Some(&state.tracker))
}

#[tauri::command]
fn close_all_sticky_windows_cmd(app: AppHandle, state: State<'_, AppRuntime>) {
    let dir = current_data_dir(&state);
    close_all_sticky_windows(&app, Some(&dir), Some(&state.tracker));
}

#[tauri::command]
fn set_sticky_pinned_cmd(
    app: AppHandle,
    sticky_id: String,
    pinned: bool,
    state: State<'_, AppRuntime>,
    sticky_state: State<'_, StickyState>,
) -> Result<Option<serde_json::Value>, String> {
    let dir = current_data_dir(&state);
    let updated = {
        let _guard = sticky_state.shard_lock.lock().unwrap();
        update_sticky_pinned_in_file(&dir, &sticky_id, pinned, &state.tracker)?
    };
    apply_sticky_pinned(&app, &sticky_id, pinned)?;
    if let Some(ref val) = updated {
        let _ = app.emit("workspace://stickies-changed", val.clone());
    }
    Ok(updated)
}

#[tauri::command]
fn set_sticky_opacity_cmd(
    app: AppHandle,
    sticky_id: String,
    opacity: f64,
) -> Result<f64, String> {
    apply_sticky_opacity(&app, &sticky_id, opacity)
}

#[tauri::command]
fn get_sticky_bounds_cmd(
    sticky_id: String,
    sticky_state: State<'_, StickyState>,
) -> StickyBounds {
    sticky_state.get_bounds(&sticky_id)
}

#[tauri::command]
fn list_open_sticky_ids_cmd(sticky_state: State<'_, StickyState>) -> Vec<String> {
    sticky_state.list_open()
}

#[tauri::command]
fn open_stickies_in_main_cmd(app: AppHandle) {
    tray::show_main_window(&app);
    let _ = app.emit_to("main", "workspace://navigate-view", "stickies");
}

// ================= MOBILE ACCESS COMMANDS =================

#[tauri::command]
fn get_mobile_server_status_cmd(mobile: State<'_, MobileServerState>) -> MobileServerStatus {
    mobile.get_status()
}

#[tauri::command]
fn start_mobile_server_cmd(
    auto_stop_minutes: Option<u32>,
    state: State<'_, AppRuntime>,
    mobile: State<'_, MobileServerState>,
) -> Result<MobileServerStatus, String> {
    let status = mobile.start(auto_stop_minutes)?;
    {
        let mut cfg = state.config.lock().unwrap();
        cfg.mobile_auto_stop_minutes = status.auto_stop_minutes;
        let _ = save_app_config(&state.config_path, &cfg);
    }
    Ok(status)
}

#[tauri::command]
fn stop_mobile_server_cmd(mobile: State<'_, MobileServerState>) -> MobileServerStatus {
    mobile.stop()
}

#[tauri::command]
fn retry_mobile_tunnel_cmd(mobile: State<'_, MobileServerState>) -> MobileServerStatus {
    mobile.retry_tunnel()
}

#[tauri::command]
fn update_mobile_auto_stop_cmd(
    auto_stop_minutes: u32,
    state: State<'_, AppRuntime>,
    mobile: State<'_, MobileServerState>,
) -> Result<MobileServerStatus, String> {
    let status = mobile.set_auto_stop_minutes(auto_stop_minutes);
    {
        let mut cfg = state.config.lock().unwrap();
        cfg.mobile_auto_stop_minutes = status.auto_stop_minutes;
        let _ = save_app_config(&state.config_path, &cfg);
    }
    Ok(status)
}

#[tauri::command]
fn refresh_mobile_pairing_cmd(mobile: State<'_, MobileServerState>) -> MobileServerStatus {
    mobile.refresh_pairing()
}

#[tauri::command]
fn revoke_mobile_session_cmd(
    session_id: Option<String>,
    revoke_all: Option<bool>,
    mobile: State<'_, MobileServerState>,
) -> MobileServerStatus {
    mobile.revoke_session(session_id.as_deref(), revoke_all.unwrap_or(false))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build());

    #[cfg(target_os = "macos")]
    let builder = builder.plugin(tauri_nspanel::init());

    builder
        .setup(|app| {
            let config_dir = app
                .path()
                .app_config_dir()
                .expect("failed to resolve app config dir");
            // On macOS, default fresh installs to `~/Anchor` instead of `~/Documents/Anchor`
            // so new workspaces avoid macOS TCC Documents-folder prompts out of the box.
            // Existing users with a saved `config.json` keep their configured paths untouched.
            #[cfg(target_os = "macos")]
            let default_data_dir = app
                .path()
                .home_dir()
                .unwrap_or_else(|_| config_dir.clone())
                .join("Anchor");
            #[cfg(not(target_os = "macos"))]
            let default_data_dir = app
                .path()
                .document_dir()
                .unwrap_or_else(|_| config_dir.clone())
                .join("Anchor");
            let config_path = config_dir.join("config.json");

            let config = load_app_config(&config_path, &default_data_dir);
            let data_dir = PathBuf::from(&config.data_dir);
            let _ = std::fs::create_dir_all(&data_dir);

            let initial_shortcuts = read_shortcuts_spec(&config);
            let initial_clipboard_policy = ClipboardPolicy {
                enabled: config.clipboard_enabled,
                retention: config.clipboard_retention.clone(),
                max_size_mb: config.clipboard_max_size_mb,
                ignored_apps: config.clipboard_ignored_apps.clone(),
            };
            let initial_mobile_auto_stop = config.mobile_auto_stop_minutes;

            let base_cache_dir = app
                .path()
                .app_cache_dir()
                .unwrap_or_else(|_| config_dir.join("cache"));
            let clipboard_cache_dir = base_cache_dir.join("clipboard");
            let clipboard_runtime = ClipboardRuntime::new(clipboard_cache_dir, initial_clipboard_policy);
            app.manage(clipboard_runtime.clone());
            app.manage(ScreenshotRuntime::new(base_cache_dir.join("pins")));
            app.manage(TranslateRuntime::new(
                base_cache_dir.join("translate-models"),
            ));

            let tracker = SelfWriteTracker::default();
            let shard_lock = Arc::new(Mutex::new(()));
            let runtime = AppRuntime {
                config_path,
                config: Mutex::new(config),
                tracker: tracker.clone(),
                shard_lock: shard_lock.clone(),
            };
            app.manage(runtime);
            app.manage(Arc::new(ExitFlushCoordinator::new()));
            app.manage(StickyState::new(&config_dir, shard_lock.clone()));

            // Initialize Mobile Companion HTTP server state (off by default)
            let app_for_dir = app.handle().clone();
            let app_for_prefs = app.handle().clone();
            let app_for_assets = app.handle().clone();
            let dev_asset_fallback = default_dist_asset_loader();
            let app_for_shard = app.handle().clone();
            let app_for_docs = app.handle().clone();
            let app_for_status = app.handle().clone();

            let mobile_state = MobileServerState::new(
                initial_mobile_auto_stop,
                Arc::new(move || {
                    let rt = app_for_dir.state::<AppRuntime>();
                    current_data_dir(&rt)
                }),
                Arc::new(move || {
                    let rt = app_for_prefs.state::<AppRuntime>();
                    let cfg = rt.config.lock().unwrap();
                    MobileUiPrefs {
                        lang: cfg.lang.clone(),
                        accent: cfg.accent.clone(),
                        theme: cfg.theme.clone(),
                    }
                }),
                tracker.clone(),
                shard_lock,
                Arc::new(move |key: &str| {
                    if let Some(asset) = app_for_assets.asset_resolver().get(key.to_string()) {
                        return Some(StaticAsset {
                            bytes: asset.bytes,
                            mime: asset.mime_type,
                        });
                    }
                    dev_asset_fallback(key)
                }),
                Arc::new(move |evt| {
                    let _ = app_for_shard.emit_to("main", "workspace://mobile-shard-updated", evt);
                }),
                Arc::new(move || {
                    let _ = app_for_docs.emit_to("main", "workspace://docs-external-change", ());
                }),
                Arc::new(move |st| {
                    update_tray_mobile_status(&app_for_status, st.running);
                    let _ = app_for_status.emit_to("main", "mobile://status-changed", st);
                }),
            );
            app.manage(mobile_state);

            if let Ok(tray_state) = setup_tray(app.handle()) {
                app.manage(tray_state);
            }

            // Pre-warm hidden floating Quick Capture, Clipboard Clothesline & Screenshot Overlay windows,
            // start system clipboard monitor, and register all 4 global shortcuts
            let _ = ensure_quick_capture_window(app.handle());
            let _ = ensure_clothesline_window(app.handle());
            let _ = ensure_screenshot_overlay_window(app.handle());
            start_clipboard_background_tasks(app.handle().clone(), clipboard_runtime);
            if let Err(err) = sync_all_global_shortcuts(
                app.handle(),
                &GlobalShortcutsSpec::default(),
                &initial_shortcuts,
            ) {
                eprintln!("[Anchor] Global shortcut registration warning: {err}");
            }

            // Prune leftover empty stickies & auto-open ONLY non-empty stickies marked `autoOpen: true`
            // BEFORE starting the background FSEvents file watcher so startup disk reads don't race TCC.
            open_auto_open_stickies(app.handle(), &data_dir, &tracker);

            let active_watcher =
                start_watcher(app.handle().clone(), data_dir.clone(), tracker.clone()).ok();
            app.manage(WatcherState(Arc::new(Mutex::new(active_watcher))));

            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                if let Some(sid) = sticky_id_from_label(window.label()) {
                    if let Some(wv) = window.app_handle().get_webview_window(window.label()) {
                        capture_window_bounds(window.app_handle(), &wv, sid);
                    }
                }
            }
            WindowEvent::Focused(false) => {
                if window.label() == CLIPBOARD_WINDOW_LABEL {
                    let app = window.app_handle();
                    let suppressed = app
                        .try_state::<Arc<ClipboardRuntime>>()
                        .map(|cb| cb.is_blur_hide_suppressed())
                        .unwrap_or(false);
                    if !suppressed {
                        let _ = hide_clothesline_window(app);
                    }
                }
            }
            WindowEvent::CloseRequested { api, .. } => {
                if window.label() == QUICK_CAPTURE_LABEL {
                    api.prevent_close();
                    let _ = hide_quick_capture_window(window.app_handle());
                    return;
                }
                if window.label() == CLIPBOARD_WINDOW_LABEL {
                    api.prevent_close();
                    let _ = hide_clothesline_window(window.app_handle());
                    return;
                }
                if window.label() == SCREENSHOT_OVERLAY_LABEL {
                    api.prevent_close();
                    hide_screenshot_overlay(window.app_handle(), true);
                    return;
                }
                if let Some(pid) = pin_id_from_label(window.label()) {
                    api.prevent_close();
                    let _ = close_pin_window(window.app_handle(), pid);
                    return;
                }
                if let Some(sid) = sticky_id_from_label(window.label()) {
                    api.prevent_close();
                    let app = window.app_handle();
                    let rt_info = app
                        .try_state::<AppRuntime>()
                        .map(|rt| (current_data_dir(&rt), rt.tracker.clone()));
                    if let Some((dir, trk)) = rt_info {
                        let _ = close_sticky_window(app, sid, Some(&dir), Some(&trk));
                    } else {
                        let _ = close_sticky_window(app, sid, None, None);
                    }
                    return;
                }
                let app = window.app_handle();
                let should_hide = app
                    .try_state::<AppRuntime>()
                    .and_then(|rt| rt.config.lock().ok().map(|c| c.close_to_tray))
                    .unwrap_or(true);
                if should_hide {
                    api.prevent_close();
                    let _ = window.hide();
                } else {
                    api.prevent_close();
                    request_graceful_exit(app);
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            get_app_config,
            save_app_config_cmd,
            pick_data_dir,
            switch_data_dir,
            switch_storage_mode_cmd,
            open_data_dir,
            load_workspace_cmd,
            save_shard_cmd,
            append_quick_capture_item_cmd,
            confirm_flush_before_exit_cmd,
            export_markdown_report_cmd,
            list_snapshots_cmd,
            restore_snapshot_cmd,
            update_tray_badge_cmd,
            toggle_quick_capture_cmd,
            hide_quick_capture_cmd,
            update_quick_capture_shortcut_cmd,
            update_sticky_shortcut_cmd,
            update_clipboard_shortcut_cmd,
            update_screenshot_shortcut_cmd,
            notify_quick_capture_saved_cmd,
            toggle_clipboard_window_cmd,
            hide_clipboard_window_cmd,
            set_clipboard_blur_suppressed_cmd,
            list_clipboard_items_cmd,
            read_clipboard_asset_cmd,
            paste_clipboard_item_cmd,
            copy_clipboard_item_cmd,
            toggle_clipboard_favorite_cmd,
            rename_clipboard_item_cmd,
            delete_clipboard_item_cmd,
            clear_clipboard_history_cmd,
            set_clipboard_paused_cmd,
            get_clipboard_stats_cmd,
            open_clipboard_cache_dir_cmd,
            check_macos_permissions_cmd,
            request_macos_permission_cmd,
            open_macos_privacy_settings_cmd,
            reset_macos_permission_cmd,
            start_screenshot_cmd,
            get_screenshot_session_cmd,
            read_screenshot_frame_cmd,
            reveal_screenshot_overlay_cmd,
            cancel_screenshot_cmd,
            complete_screenshot_copy_cmd,
            copy_screenshot_color_cmd,
            save_screenshot_file_cmd,
            pin_screenshot_cmd,
            pin_clipboard_image_cmd,
            read_pin_image_cmd,
            get_pin_meta_cmd,
            set_pin_opacity_cmd,
            close_pin_window_cmd,
            close_all_pin_windows_cmd,
            copy_pin_image_cmd,
            save_pin_image_cmd,
            ocr_screenshot_region_cmd,
            copy_screenshot_text_cmd,
            get_translation_engine_info_cmd,
            list_translation_lang_packs_cmd,
            translate_texts_native_cmd,
            request_macos_translation_download_cmd,
            resolve_local_translation_route_cmd,
            download_translation_lang_pack_cmd,
            cancel_translation_download_cmd,
            delete_translation_lang_pack_cmd,
            read_translation_asset_cmd,
            open_os_language_settings_cmd,
            open_translate_cache_dir_cmd,
            open_new_draft_sticky_cmd,
            upsert_sticky_cmd,
            open_sticky_window_cmd,
            close_sticky_window_cmd,
            close_all_sticky_windows_cmd,
            set_sticky_pinned_cmd,
            set_sticky_opacity_cmd,
            get_sticky_bounds_cmd,
            list_open_sticky_ids_cmd,
            open_stickies_in_main_cmd,
            pick_attachment_files_cmd,
            import_attachment_file_cmd,
            save_attachment_bytes_cmd,
            read_attachment_data_url_cmd,
            open_attachment_cmd,
            reveal_attachment_cmd,
            open_external_url_cmd,
            delete_attachment_file_cmd,
            cleanup_orphan_attachments_cmd,
            try_import_local_path_cmd,
            git_status_cmd,
            git_test_connection_cmd,
            git_init_bind_cmd,
            git_clone_into_dir_cmd,
            git_pull_prepare_cmd,
            git_commit_and_push_cmd,
            list_docs_tree_cmd,
            read_doc_file_cmd,
            write_doc_file_cmd,
            create_doc_folder_cmd,
            rename_doc_entry_cmd,
            delete_doc_entry_cmd,
            import_md_files_cmd,
            import_md_folder_cmd,
            import_doc_paths_cmd,
            export_doc_file_cmd,
            export_doc_pdf_cmd,
            reveal_doc_entry_cmd,
            search_docs_cmd,
            get_mobile_server_status_cmd,
            start_mobile_server_cmd,
            stop_mobile_server_cmd,
            retry_mobile_tunnel_cmd,
            update_mobile_auto_stop_cmd,
            refresh_mobile_pairing_cmd,
            revoke_mobile_session_cmd,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Anchor")
        .run(|app_handle, event| {
            match event {
                tauri::RunEvent::ExitRequested { api, code, .. } => {
                    // 拦截 macOS Cmd+Q / 程序坞退出等系统级退出请求（code 为 None），先协调主窗与便签刷盘再调用 app.exit(0)
                    if code.is_none() && app_handle.try_state::<Arc<ExitFlushCoordinator>>().is_some() {
                        api.prevent_exit();
                        request_graceful_exit(app_handle);
                    }
                }
                tauri::RunEvent::Exit => {
                    if let Some(mobile) = app_handle.try_state::<MobileServerState>() {
                        let _ = mobile.stop();
                    }
                    if let Some(cb) = app_handle.try_state::<Arc<ClipboardRuntime>>() {
                        cb.on_app_exit();
                    }
                    if let Some(ss) = app_handle.try_state::<Arc<ScreenshotRuntime>>() {
                        ss.on_app_exit();
                    }
                }
                #[cfg(target_os = "macos")]
                tauri::RunEvent::Reopen { .. } => {
                    tray::show_main_window(app_handle);
                }
                _ => {}
            }
        });
}

#[cfg(test)]
mod tests {
    /// Regression guard for Windows WebView2 deadlock (tauri-apps/wry#583):
    /// Every `#[tauri::command]` that may invoke `WebviewWindowBuilder::build()` must be `async fn`,
    /// and tray/global-shortcut entrypoints must offload window creation off the main event-loop thread.
    #[test]
    fn window_creating_commands_must_be_async_for_windows_webview2() {
        let lib_src = include_str!("lib.rs");
        for cmd in [
            "open_new_draft_sticky_cmd",
            "open_sticky_window_cmd",
            "toggle_quick_capture_cmd",
            "toggle_clipboard_window_cmd",
            "start_screenshot_cmd",
            "pin_screenshot_cmd",
            "pin_clipboard_image_cmd",
            "export_doc_pdf_cmd",
        ] {
            let expected = format!("async fn {cmd}(");
            assert!(
                lib_src.contains(&expected),
                "Command `{cmd}` calls WebviewWindowBuilder::build() and MUST be `async fn` to avoid deadlocking Windows WebView2 (wry#583)"
            );
        }

        let tray_fn_start = lib_src
            .find("pub fn create_and_open_sticky_from_tray(")
            .expect("create_and_open_sticky_from_tray must exist");
        let tray_fn_slice = &lib_src[tray_fn_start..(tray_fn_start + 400).min(lib_src.len())];
        let tray_fn_body = tray_fn_slice.split("\n#[tauri::command]").next().unwrap_or(tray_fn_slice);
        assert!(
            tray_fn_body.contains("spawn_blocking") || tray_fn_body.contains("thread::spawn"),
            "create_and_open_sticky_from_tray runs inside tray/shortcut event handlers and MUST spawn off the main thread to avoid deadlocking Windows WebView2"
        );
    }

    #[test]
    fn macos_bundle_declares_tcc_usage_descriptions_and_bundle_signing() {
        let info_plist = include_str!("../Info.plist");
        for key in [
            "NSDocumentsFolderUsageDescription",
            "NSDesktopFolderUsageDescription",
            "NSDownloadsFolderUsageDescription",
        ] {
            assert!(
                info_plist.contains(key),
                "src-tauri/Info.plist must declare {key} for macOS TCC folder access"
            );
        }

        let tauri_conf = include_str!("../tauri.conf.json");
        assert!(
            tauri_conf.contains("\"signingIdentity\""),
            "src-tauri/tauri.conf.json must configure bundle.macOS.signingIdentity so Info.plist is bound into the app signature"
        );
    }

    #[test]
    fn release_workflow_supports_persistent_macos_cert_signing_and_dr_verification() {
        let workflow = include_str!("../../.github/workflows/release.yml");
        assert!(
            workflow.contains("Setup macOS Signing Keychain"),
            "release.yml must set up an ephemeral keychain when APPLE_CERTIFICATE is configured"
        );
        assert!(
            workflow.contains("Cleanup macOS Signing Keychain") && workflow.contains("if: always()"),
            "release.yml must clean up the ephemeral macOS signing keychain on always()"
        );
        assert!(
            workflow.contains("! grep -q \"designated => cdhash\""),
            "release.yml must block accidental ad-hoc cdhash Designated Requirements when certificate signing is active"
        );
        assert!(
            workflow.contains("Anchor.app.tar.gz"),
            "release.yml must verify the updater Anchor.app.tar.gz bundle signature as well"
        );

        let tauri_action_block = workflow
            .split("uses: tauri-apps/tauri-action@v0")
            .nth(1)
            .and_then(|rest| rest.split("- name: Verify macOS Bundle Signature").next())
            .expect("tauri-action step must exist in release.yml");
        assert!(
            !tauri_action_block.contains("APPLE_CERTIFICATE"),
            "Do not pass APPLE_CERTIFICATE directly to tauri-action; tauri-macos-sign's identity::list() rejects non-Apple self-signed certificate prefixes"
        );
    }
}
