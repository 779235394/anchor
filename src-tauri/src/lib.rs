#[cfg(target_os = "macos")]
mod clipboard_macos;
mod clipboard_monitor;
mod clipboard_store;
#[cfg(target_os = "windows")]
mod clipboard_win;
mod doc_roots;
mod docs;
mod git_sync;
mod hotkey_diag; // [DEBUG-hk91]
mod mcp_server;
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
    destroy_clothesline_window, ensure_clothesline_window, hide_clothesline_window,
    start_clipboard_background_tasks, ClipboardPolicy, ClipboardRuntime, PasteClipboardResult,
    CLIPBOARD_WINDOW_LABEL,
};
use clipboard_store::{ClipboardItem, ClipboardStats, MAX_CLIPBOARD_IMAGE_BYTES};
use mcp_server::{normalize_mcp_port, McpHostHooks, McpServerState, McpServerStatus};
use ocr::{ocr_screenshot_region_blocking, prepare_image_for_ocr, run_ocr_on_prepared, OcrResult};
use permissions::MacosPermissionsStatus;
use screenshot::{
    close_all_pin_windows, close_pin_window, complete_screenshot_copy, copy_pin_image,
    copy_screenshot_color, copy_screenshot_text, destroy_screenshot_overlay_window,
    ensure_screenshot_overlay_window, handle_pin_context_menu_event, hide_screenshot_overlay,
    pin_clipboard_image_blocking, pin_id_from_label, pin_screenshot_blocking,
    reveal_screenshot_overlay, save_pin_image_blocking, save_screenshot_file_blocking,
    set_pin_opacity, show_pin_context_menu, start_screenshot_blocking, LogicalRect, ScreenPinMeta,
    ScreenshotMonitorSession, ScreenshotRuntime, SCREENSHOT_OVERLAY_LABEL,
};
use translate::{
    open_os_language_settings, LocalRouteCheckResult, MacosDownloadResult, NativeTranslateResult,
    TranslateRuntime, TranslationEngineInfo, TranslationLangPackStatus,
};

use doc_roots::{
    handle_system_open_path, import_external_doc_asset_path, list_doc_roots, mount_file_root,
    mount_file_root_parent, mount_folder_root, prune_overlapping_roots_for_data_dirs,
    read_external_doc_asset, relocate_doc_root, resolve_doc_root, save_external_doc_asset_bytes,
    unmount_doc_root, DocRootInfo, PendingOpenPathsState, PickDocRootResult, ResolvedDocRoot,
    SystemOpenPathResult,
};
use docs::{
    build_knowledge_graph, create_doc_folder_in_root, delete_doc_entry_in_root,
    import_doc_paths_in_root, import_md_file_in_root, import_md_folder_in_root,
    list_doc_history_in_root, list_docs_tree_in_root, migrate_doc_history_on_rename_in_root,
    purge_doc_history_for_external_root, purge_search_index_for_path, read_doc_file_in_root,
    read_doc_history_snapshot_in_root, read_doc_pdf_bytes_in_root,
    record_doc_history_snapshot_in_root, rename_doc_entry_in_root, resolve_doc_path_in_root,
    search_docs_in_root, write_doc_file_in_root, DocEntry, DocFileContent, DocHistoryEntry,
    DocSearchHit, FolderImportResult, KnowledgeGraphPayload, PathsImportResult,
};

use git_sync::{
    get_git_status, get_git_status_with_options, git_clone_into_dir, git_commit_and_push,
    git_init_bind, git_pull_prepare, git_test_connection, is_valid_git_branch_name, GitAuth,
    GitConnectionResult, GitPullResult, GitPushResult, GitStatus,
};
use quick_capture::{
    destroy_quick_capture_window, ensure_quick_capture_window, hide_quick_capture_window,
    sync_all_global_shortcuts, toggle_quick_capture_window, GlobalShortcutsSpec,
    QUICK_CAPTURE_LABEL,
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
    load_app_config, load_workspace, normalize_ui_skin, read_attachment_data_url,
    resolve_attachment_path, restore_snapshot, save_app_config, save_attachment_bytes,
    save_shard_with_options, try_import_local_path, AppConfig, OrphanCleanupResult, SaveResult,
    SelfWriteTracker, SnapshotInfo, StoredAttachmentMeta, SwitchStorageModeResult, WorkspaceBundle,
};
#[cfg(target_os = "macos")]
use tauri::{
    window::{Effect, EffectState, EffectsBuilder},
    TitleBarStyle,
};
#[cfg(target_os = "windows")]
use tauri::window::{Effect, EffectsBuilder};
use tauri::{
    AppHandle, Emitter, Manager, State, Theme, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use mobile_server::{
    default_dist_asset_loader, MobileServerState, MobileServerStatus, MobileUiPrefs, StaticAsset,
};
use tray::{setup_tray, update_tray_badge, update_tray_mobile_status};
use watcher::{start_watcher, ExternalRootsWatcher, ExternalWatcherState, WatcherState};

struct ExitFlushSession {
    expected_windows: HashSet<String>,
    acked_windows: HashSet<String>,
    done_tx: Option<mpsc::Sender<()>>,
}

/// 退出前与动作前刷盘协调器：支持多会话并发确认，协调主窗口与全部桌面便签窗口落盘内存草稿
struct ExitFlushCoordinator {
    exiting: AtomicBool,
    seq: AtomicU64,
    sessions: Mutex<std::collections::HashMap<String, ExitFlushSession>>,
}

impl ExitFlushCoordinator {
    fn new() -> Self {
        Self {
            exiting: AtomicBool::new(false),
            seq: AtomicU64::new(1),
            sessions: Mutex::new(std::collections::HashMap::new()),
        }
    }

    fn acknowledge(&self, request_id: &str, window_label: &str) {
        let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let finished = {
            let Some(session) = guard.get_mut(request_id) else {
                return;
            };
            session.acked_windows.insert(window_label.to_string());
            if session
                .expected_windows
                .iter()
                .all(|w| session.acked_windows.contains(w))
            {
                if let Some(tx) = session.done_tx.take() {
                    let _ = tx.send(());
                }
                true
            } else {
                false
            }
        };
        if finished {
            guard.remove(request_id);
        }
    }

    /// 注册一次跨窗口刷盘会话，返回会话编号与完成通知接收端
    fn begin_session(
        &self,
        prefix: &str,
        expected_windows: HashSet<String>,
    ) -> (String, mpsc::Receiver<()>) {
        let request_id = format!("{prefix}-{}", self.seq.fetch_add(1, Ordering::Relaxed));
        let (done_tx, done_rx) = mpsc::channel::<()>();
        let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        guard.insert(
            request_id.clone(),
            ExitFlushSession {
                expected_windows,
                acked_windows: HashSet::new(),
                done_tx: Some(done_tx),
            },
        );
        (request_id, done_rx)
    }

    /// 清理超时或已结束的会话，防止残留占用内存
    fn remove_session(&self, request_id: &str) {
        let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        guard.remove(request_id);
    }
}

/// 同步协调目标窗口（可选主窗口 + 全部已打开桌面便签窗）落盘内存草稿并刷新便签窗口几何（阻塞至全部确认或硬超时）
pub(crate) fn flush_windows_blocking(app: &AppHandle, include_main: bool, timeout_ms: u64) {
    if let Some(sticky) = app.try_state::<StickyState>() {
        sticky.flush_bounds_now();
    }
    let Some(coord) = app.try_state::<Arc<ExitFlushCoordinator>>() else {
        return;
    };

    let mut targets: HashSet<String> = HashSet::new();
    if include_main && app.get_webview_window("main").is_some() {
        targets.insert("main".to_string());
    }
    for (label, _) in app.webview_windows() {
        if sticky_id_from_label(&label).is_some() {
            targets.insert(label);
        }
    }
    if targets.is_empty() {
        return;
    }

    let (request_id, done_rx) = coord.begin_session("flush", targets.clone());
    for label in &targets {
        let _ = app.emit_to(
            label.as_str(),
            "workspace://flush-before-exit",
            request_id.clone(),
        );
    }
    let _ = done_rx.recv_timeout(Duration::from_millis(timeout_ms));
    coord.remove_session(&request_id);
    if let Some(sticky) = app.try_state::<StickyState>() {
        sticky.flush_bounds_now();
    }
}

/// 供前端在重启更新或权限重置前显式触发跨窗口草稿落盘（不退出进程）
#[tauri::command]
async fn flush_all_windows_cmd(app: AppHandle, include_main: Option<bool>) -> Result<(), String> {
    let want_main = include_main.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        flush_windows_blocking(&app, want_main, 1200);
    })
    .await
    .map_err(|e| format!("Failed to flush windows: {e}"))?;
    Ok(())
}

/// 发起优雅退出：先同步刷盘便签几何并通知主窗口与已开便签窗口刷盘（带 1500ms 硬超时防卡死），完成后再停服退出
pub fn request_graceful_exit(app: &AppHandle) {
    if let Some(sticky) = app.try_state::<StickyState>() {
        sticky.flush_bounds_now();
    }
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
        if let Some(mcp) = app.try_state::<McpServerState>() {
            let _ = mcp.stop();
        }
        if let Some(mobile) = app.try_state::<MobileServerState>() {
            let _ = mobile.stop();
        }
        app.exit(0);
        return;
    }

    let (request_id, done_rx) = coord.begin_session("exit", targets.clone());

    for label in &targets {
        let _ = app.emit_to(label.as_str(), "workspace://flush-before-exit", request_id.clone());
    }

    let app_handle = app.clone();
    std::thread::spawn(move || {
        let _ = done_rx.recv_timeout(Duration::from_millis(1500));
        if let Some(c) = app_handle.try_state::<Arc<ExitFlushCoordinator>>() {
            c.remove_session(&request_id);
        }
        if let Some(sticky) = app_handle.try_state::<StickyState>() {
            sticky.flush_bounds_now();
        }
        if let Some(mcp) = app_handle.try_state::<McpServerState>() {
            let _ = mcp.stop();
        }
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

/// 根据可选 `root_id` 安全解析当前知识库根（外部根必须在本机已挂载列表中）
fn resolve_runtime_doc_root(
    state: &AppRuntime,
    root_id: Option<&str>,
) -> Result<ResolvedDocRoot, String> {
    let cfg = state.config.lock().unwrap();
    resolve_doc_root(&cfg, root_id)
}

/// 将当前配置中的外部挂载根列表同步到独立外部根监听器
fn sync_external_watcher_from_config(app: &AppHandle, state: &AppRuntime) {
    let roots = {
        let cfg = state.config.lock().unwrap();
        cfg.doc_roots.clone()
    };
    if let Some(ext_watcher) = app.try_state::<ExternalWatcherState>() {
        if let Ok(guard) = ext_watcher.0.lock() {
            if let Some(ref w) = *guard {
                w.sync_roots(&roots);
            }
        }
    }
}

/// 清理被卸载或因切目录冲突而移除的外部根对应的内存搜索索引与本机历史桶
fn cleanup_removed_external_root(app: &AppHandle, root: &doc_roots::DocRootConfig) {
    purge_search_index_for_path(&PathBuf::from(&root.path));
    if let Ok(cache_dir) = app.path().app_cache_dir() {
        purge_doc_history_for_external_root(&cache_dir, &root.id);
    }
}

/// 清理被新文件夹根自动吸收的旧单文件根对应的内存搜索索引与本机历史桶
fn cleanup_absorbed_file_roots(
    app: &AppHandle,
    before: &[doc_roots::DocRootConfig],
    absorbed: &[doc_roots::AbsorbedFileRoot],
) {
    for item in absorbed {
        if let Some(old_cfg) = before.iter().find(|r| r.id == item.old_root_id) {
            cleanup_removed_external_root(app, old_cfg);
        }
    }
}

/// 从命令行参数中提取真实存在的本地文件或文件夹路径（供 Windows 冷启动与单实例转发使用）
#[cfg(target_os = "windows")]
fn extract_openable_cli_paths<I: IntoIterator<Item = String>>(args: I) -> Vec<PathBuf> {
    args.into_iter()
        .skip(1)
        .filter(|arg| {
            let trimmed = arg.trim();
            !trimmed.is_empty() && !trimmed.starts_with('-')
        })
        .map(PathBuf::from)
        .filter(|p| p.exists())
        .collect()
}

/// 在运行时统一挂载或定位一批本地路径（同步落盘配置、清理被吸收单文件根并刷新外部监听）
fn open_paths_in_runtime(
    app: &AppHandle,
    paths: &[PathBuf],
) -> Result<Vec<SystemOpenPathResult>, String> {
    let state = app.state::<AppRuntime>();
    let mut results: Vec<SystemOpenPathResult> = Vec::new();
    let before_roots = {
        let _guard = state.shard_lock.lock().unwrap();
        let mut cfg = state.config.lock().unwrap();
        let before = cfg.doc_roots.clone();
        for p in paths {
            results.push(handle_system_open_path(&mut cfg, p));
        }
        if cfg.doc_roots != before {
            if let Err(err) = save_app_config(&state.config_path, &cfg) {
                // 写盘失败时回滚内存配置，防止外部根状态与磁盘 config.json 脱节
                cfg.doc_roots = before;
                return Err(err);
            }
        }
        before
    };
    for item in &results {
        cleanup_absorbed_file_roots(app, &before_roots, &item.absorbed_file_roots);
    }
    sync_external_watcher_from_config(app, &state);
    Ok(results)
}

/// 统一处理来自系统级打开（macOS `Opened` / Windows 单实例或冷启动）的路径列表
fn process_incoming_open_paths(app: &AppHandle, paths: Vec<PathBuf>) {
    if paths.is_empty() {
        return;
    }
    let Some(pending) = app.try_state::<PendingOpenPathsState>() else {
        return;
    };
    if !pending.is_frontend_ready() {
        pending.enqueue(paths);
        return;
    }
    let app_handle = app.clone();
    std::thread::spawn(move || {
        let results = open_paths_in_runtime(&app_handle, &paths).unwrap_or_default();
        tray::show_main_window(&app_handle);
        if !results.is_empty() {
            let _ = app_handle.emit("app://open-paths", &results);
        }
    });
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
    config.ui_skin = normalize_ui_skin(&config.ui_skin).to_string();
    config.data_dir = config.active_data_dir().to_string_lossy().to_string();
    let (prev_spec, prefs_changed) = {
        let mut guard = state.config.lock().unwrap();
        // 严守安全边界：外部挂载根列表与本地 MCP 服务配置只能由后端专用命令变更，禁止前端通用保存覆写
        config.doc_roots = guard.doc_roots.clone();
        config.mcp_enabled = guard.mcp_enabled;
        config.mcp_port = guard.mcp_port;
        config.mcp_token = guard.mcp_token.clone();
        config.mcp_confirm_delete = guard.mcp_confirm_delete;
        config.mcp_recent_dirs = guard.mcp_recent_dirs.clone();
        save_app_config(&state.config_path, &config)?;
        let prev = read_shortcuts_spec(&guard);
        let changed = guard.theme != config.theme
            || guard.ui_accent != config.ui_accent
            || guard.ui_skin != config.ui_skin
            || guard.lang != config.lang;
        *guard = config.clone();
        (prev, changed)
    };
    if prefs_changed {
        if let Some(main_win) = app.get_webview_window("main") {
            let _ = main_win.set_theme(resolve_native_window_theme(
                &config.ui_skin,
                &config.theme,
            ));
        }
    }
    let next_spec = read_shortcuts_spec(&config);
    sync_prewarmed_hidden_windows(&app, &prev_spec, &next_spec);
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
            "uiAccent": config.ui_accent,
            "uiSkin": config.ui_skin,
            "lang": config.lang,
            "screenshotTranslateTargetLang": config.screenshot_translate_target_lang,
        }),
    );
    if prefs_changed {
        if let Some(mobile) = app.try_state::<MobileServerState>() {
            if mobile.is_running() {
                mobile.broadcast_external_change("prefs");
            }
        }
    }
    Ok(config)
}

#[tauri::command]
async fn pick_data_dir(app: AppHandle) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .blocking_pick_folder()
            .map(|fp| fp.to_string())
    })
    .await
    .ok()
    .flatten()
}

/// 异步切换数据目录，按迁移模式复制或初始化目录并重建文件监听器
#[tauri::command]
async fn switch_data_dir(
    app: AppHandle,
    target_dir: String,
    mode: String,
) -> Result<WorkspaceBundle, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntime>();
        let watcher_state = app.state::<WatcherState>();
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
                    if !st.is_detached && is_valid_git_branch_name(&st.branch) {
                        cfg.git_branch = st.branch;
                    }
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
            let pruned = prune_overlapping_roots_for_data_dirs(&mut cfg);
            save_app_config(&state.config_path, &cfg)?;
            for removed in &pruned {
                cleanup_removed_external_root(&app, removed);
            }
        }
        sync_external_watcher_from_config(&app, &state);

        if let Ok(mut w_guard) = watcher_state.0.lock() {
            *w_guard = start_watcher(app.clone(), target.clone(), state.tracker.clone()).ok();
        }
        close_all_sticky_windows(&app, Some(&current), Some(&state.tracker));
        if let Some(mobile) = app.try_state::<MobileServerState>() {
            mobile.broadcast_external_change("workspace-switched");
        }

        load_workspace(&target)
    })
    .await
    .map_err(|e| format!("Failed to switch data dir: {e}"))?
}

/// 异步切换本地/Git 存储模式并处理工作区数据迁移与目录切换
#[tauri::command]
async fn switch_storage_mode_cmd(
    app: AppHandle,
    mode: String,
    migration: String,
) -> Result<SwitchStorageModeResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if mode != "local" && mode != "git" {
            return Err(format!("Unsupported storage mode: {mode}"));
        }
        let state = app.state::<AppRuntime>();
        let watcher_state = app.state::<WatcherState>();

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
                    if !st.is_detached && is_valid_git_branch_name(&st.branch) {
                        cfg.git_branch = st.branch;
                    }
                }
            }
            let pruned = prune_overlapping_roots_for_data_dirs(&mut cfg);
            save_app_config(&state.config_path, &cfg)?;
            for removed in &pruned {
                cleanup_removed_external_root(&app, removed);
            }
            (src, dst, cfg.clone())
        };
        sync_external_watcher_from_config(&app, &state);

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
    })
    .await
    .map_err(|e| format!("Failed to switch storage mode: {e}"))?
}

#[tauri::command]
fn open_data_dir(app: AppHandle, state: State<'_, AppRuntime>) -> Result<(), String> {
    let dir = current_data_dir(&state);
    let _ = std::fs::create_dir_all(&dir);
    app.opener()
        .open_path(dir.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| format!("Failed to open data directory: {e}"))
}

/// 异步加载当前工作区全部分片数据包
#[tauri::command]
async fn load_workspace_cmd(app: AppHandle) -> Result<WorkspaceBundle, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntime>();
        let dir = current_data_dir(&state);
        load_workspace(&dir)
    })
    .await
    .map_err(|e| format!("Failed to load workspace: {e}"))?
}

/// 保存工作区数据分片；默认与磁盘记录做 LWW 合并并清理 3 天过期墓碑，`replace = Some(true)` 时执行全量覆盖
#[tauri::command]
async fn save_shard_cmd(
    app: AppHandle,
    shard: String,
    payload_json: String,
    replace: Option<bool>,
) -> Result<SaveResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntime>();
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
    })
    .await
    .map_err(|e| format!("Failed to save shard: {e}"))?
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

/// 异步恢复指定日期的自动快照并通知移动端全量刷新
#[tauri::command]
async fn restore_snapshot_cmd(
    app: AppHandle,
    date_key: String,
) -> Result<WorkspaceBundle, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntime>();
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
    })
    .await
    .map_err(|e| format!("Failed to restore snapshot: {e}"))?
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

/// 跟踪正在执行异步销毁（已调用 `win.destroy()` 但尚未收到 `WindowEvent::Destroyed`）的窗口标签，
/// 防止 `panel.to_window()` 还原类指针后、窗口真正销毁前被重建或呼出路径再次转换为 `NSPanel` 破坏 KVO 类指针
struct WindowDestroyGate {
    destroying: Mutex<HashSet<String>>,
    cv: std::sync::Condvar,
}

static WINDOW_DESTROY_GATE: std::sync::OnceLock<WindowDestroyGate> = std::sync::OnceLock::new();

/// 获取全局窗口销毁门控单例
fn window_destroy_gate() -> &'static WindowDestroyGate {
    WINDOW_DESTROY_GATE.get_or_init(|| WindowDestroyGate {
        destroying: Mutex::new(HashSet::new()),
        cv: std::sync::Condvar::new(),
    })
}

/// 登记指定标签窗口开始执行异步销毁；若已在销毁流程中则返回 `false` 避免重复销毁
pub(crate) fn try_begin_window_destroy(label: &str) -> bool {
    let gate = window_destroy_gate();
    let mut guard = gate.destroying.lock().unwrap_or_else(|e| e.into_inner());
    guard.insert(label.to_string())
}

/// 撤销指定标签窗口的销毁登记（仅在窗口不存在或 `win.destroy()` 调用失败时清理）
pub(crate) fn abort_window_destroy(label: &str) {
    let gate = window_destroy_gate();
    let mut guard = gate.destroying.lock().unwrap_or_else(|e| e.into_inner());
    if guard.remove(label) {
        gate.cv.notify_all();
    }
}

/// 判断指定标签窗口当前是否处于异步销毁进行中状态（供主线程 `to_panel()` 入口快速拦截）
pub(crate) fn is_window_destroying(label: &str) -> bool {
    let gate = window_destroy_gate();
    let guard = gate.destroying.lock().unwrap_or_else(|e| e.into_inner());
    guard.contains(label)
}

/// 收到 `WindowEvent::Destroyed` 时解除指定标签窗口的销毁门控并唤醒全部等待线程
pub(crate) fn notify_window_destroyed(label: &str) {
    let gate = window_destroy_gate();
    let mut guard = gate.destroying.lock().unwrap_or_else(|e| e.into_inner());
    if guard.remove(label) {
        gate.cv.notify_all();
    }
}

/// 在后台线程阻塞等待指定标签窗口完成异步销毁（收到 `WindowEvent::Destroyed`）；超时返回 `false`
pub(crate) fn wait_until_window_not_destroying(label: &str, timeout: Duration) -> bool {
    // 防止意外在 macOS 主线程等待主事件循环派发的 Destroyed 回调而死锁
    #[cfg(target_os = "macos")]
    if objc2::MainThreadMarker::new().is_some() {
        return !is_window_destroying(label);
    }

    let gate = window_destroy_gate();
    let deadline = std::time::Instant::now() + timeout;
    let mut guard = gate.destroying.lock().unwrap_or_else(|e| e.into_inner());
    while guard.contains(label) {
        let now = std::time::Instant::now();
        if now >= deadline {
            return false;
        }
        let (next_guard, wait_res) = gate
            .cv
            .wait_timeout(guard, deadline.saturating_duration_since(now))
            .unwrap_or_else(|e| e.into_inner());
        guard = next_guard;
        if wait_res.timed_out() && guard.contains(label) {
            return false;
        }
    }
    true
}

/// 主线程尝试启动闲置面板销毁时的瞬时结果
#[cfg(target_os = "macos")]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum MainDestroyStart {
    /// 本次已登记销毁门控并成功发起 `win.destroy()`
    Initiated,
    /// 该窗口已在另一处销毁流程中，调用方只需等待其 `WindowEvent::Destroyed`
    AlreadyDestroying,
    /// 窗口当前处于可见或活跃使用态，跳过销毁以免打断用户
    SkippedActive,
    /// 窗口不存在或 `win.destroy()` 调用失败
    NotPresent,
}

/// 事件驱动销毁等待协调器的最终结果，供重建流程决定是否继续建窗
#[cfg(target_os = "macos")]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum IdlePanelDestroyOutcome {
    /// 已确认旧窗口收到 `WindowEvent::Destroyed` 并完成退场
    Destroyed,
    /// 窗口处于可见或活跃状态，主动跳过本次销毁与重建
    SkippedActive,
    /// 窗口原本就不存在，可直接按开关状态补建
    NotPresent,
    /// 主线程派发或等待 `WindowEvent::Destroyed` 超时，禁止立即重建
    TimedOut,
}

/// 在主线程发起闲置面板销毁，并阻塞等待对应 `WindowEvent::Destroyed` 落定（彻底替代固定毫秒盲等）
#[cfg(target_os = "macos")]
pub(crate) fn destroy_idle_panel_and_wait_destroyed(
    app: &AppHandle,
    label: &str,
    destroy_on_main: impl FnOnce(&AppHandle) -> MainDestroyStart + Send + 'static,
) -> IdlePanelDestroyOutcome {
    let (tx, rx) = mpsc::sync_channel::<MainDestroyStart>(1);
    let app_c = app.clone();
    if app
        .run_on_main_thread(move || {
            let start = destroy_on_main(&app_c);
            let _ = tx.send(start);
        })
        .is_err()
    {
        return IdlePanelDestroyOutcome::TimedOut;
    }

    let start = match rx.recv_timeout(Duration::from_secs(5)) {
        Ok(v) => v,
        Err(_) => {
            hotkey_diag::log_event(
                "PANEL_DESTROY_TIMEOUT",
                &format!("label={label} stage=main_dispatch"),
            );
            hotkey_diag::mark_pending_topology_recheck();
            return IdlePanelDestroyOutcome::TimedOut;
        }
    };

    match start {
        MainDestroyStart::SkippedActive => IdlePanelDestroyOutcome::SkippedActive,
        MainDestroyStart::NotPresent => IdlePanelDestroyOutcome::NotPresent,
        MainDestroyStart::Initiated | MainDestroyStart::AlreadyDestroying => {
            if wait_until_window_not_destroying(label, Duration::from_secs(5)) {
                IdlePanelDestroyOutcome::Destroyed
            } else {
                hotkey_diag::log_event(
                    "PANEL_DESTROY_TIMEOUT",
                    &format!("label={label} stage=destroyed_event"),
                );
                hotkey_diag::mark_pending_topology_recheck();
                IdlePanelDestroyOutcome::TimedOut
            }
        }
    }
}

#[cfg(target_os = "macos")]
static MACOS_SCREEN_CHANGE_SEQ: AtomicU64 = AtomicU64::new(0);
#[cfg(target_os = "macos")]
static MACOS_SCREEN_REBUILD_PENDING: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "macos")]
static MACOS_SCREEN_REBUILD_LOCK: std::sync::OnceLock<tokio::sync::Mutex<()>> =
    std::sync::OnceLock::new();

/// 获取 macOS 显示器变更重建串行锁，防止多轮防抖重建重叠交错
#[cfg(target_os = "macos")]
fn macos_screen_rebuild_lock() -> &'static tokio::sync::Mutex<()> {
    MACOS_SCREEN_REBUILD_LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

/// 系统即将进入休眠或息屏时取消尚未执行的防抖重建；若确有待执行重建被取消则返回 `true` 以便唤醒后补建
#[cfg(target_os = "macos")]
pub(crate) fn cancel_pending_macos_screen_rebuild() -> bool {
    MACOS_SCREEN_CHANGE_SEQ.fetch_add(1, Ordering::AcqRel);
    MACOS_SCREEN_REBUILD_PENDING.swap(false, Ordering::AcqRel)
}

/// 在串行重建每个闲置面板前复核序号是否仍为最新且系统未重新进入休眠/息屏
#[cfg(target_os = "macos")]
fn should_continue_macos_screen_rebuild(seq: u64) -> bool {
    if MACOS_SCREEN_CHANGE_SEQ.load(Ordering::Acquire) != seq {
        return false;
    }
    if hotkey_diag::is_macos_sleeping_or_display_asleep() {
        hotkey_diag::mark_pending_topology_recheck();
        return false;
    }
    true
}

/// 活跃截图会话收起后，复用串行重建锁安全执行被延后的截图遮罩面板重建
#[cfg(target_os = "macos")]
pub(crate) fn schedule_macos_overlay_rebuild_after_hide(app: &AppHandle) {
    let app_c = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(80)).await;
        if hotkey_diag::is_macos_sleeping_or_display_asleep() {
            hotkey_diag::mark_pending_topology_recheck();
            return;
        }
        let _rebuild_guard = macos_screen_rebuild_lock().lock().await;
        if hotkey_diag::is_macos_sleeping_or_display_asleep() {
            hotkey_diag::mark_pending_topology_recheck();
            return;
        }
        let should_reprewarm = app_c
            .try_state::<AppRuntime>()
            .and_then(|rt| rt.config.lock().ok().map(|c| c.screenshot_enabled))
            .unwrap_or(false);
        let app_bg = app_c.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            screenshot::rebuild_macos_overlay_on_screen_change_blocking(&app_bg, should_reprewarm);
        })
        .await;
    });
}

/// macOS 显示器插拔 / 合盖切换 / 分辨率变更后 300ms 防抖并串行执行事件驱动的闲置预热 NSPanel 重建（F-046）
#[cfg(target_os = "macos")]
pub(crate) fn on_macos_screen_parameters_changed(app: &AppHandle) {
    let seq = MACOS_SCREEN_CHANGE_SEQ.fetch_add(1, Ordering::AcqRel) + 1;
    MACOS_SCREEN_REBUILD_PENDING.store(true, Ordering::Release);
    let app_c = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(300)).await;
        if MACOS_SCREEN_CHANGE_SEQ.load(Ordering::Acquire) != seq {
            return;
        }
        if hotkey_diag::is_macos_sleeping_or_display_asleep() {
            MACOS_SCREEN_REBUILD_PENDING.store(false, Ordering::Release);
            hotkey_diag::mark_pending_topology_recheck();
            hotkey_diag::log_event("SCREEN_REBUILD_SKIP", &format!("seq={seq} reason=sleeping"));
            return;
        }

        let _rebuild_guard = macos_screen_rebuild_lock().lock().await;
        if MACOS_SCREEN_CHANGE_SEQ.load(Ordering::Acquire) != seq {
            return;
        }
        if hotkey_diag::is_macos_sleeping_or_display_asleep() {
            MACOS_SCREEN_REBUILD_PENDING.store(false, Ordering::Release);
            hotkey_diag::mark_pending_topology_recheck();
            hotkey_diag::log_event(
                "SCREEN_REBUILD_SKIP",
                &format!("seq={seq} reason=sleeping_after_lock"),
            );
            return;
        }

        let (qc_on, clip_on, ss_on) = app_c
            .try_state::<AppRuntime>()
            .and_then(|rt| {
                rt.config
                    .lock()
                    .ok()
                    .map(|c| (c.quick_capture_enabled, c.clipboard_enabled, c.screenshot_enabled))
            })
            .unwrap_or((false, false, false));

        hotkey_diag::log_event(
            "SCREEN_PARAMS_REBUILD",
            &format!("seq={seq} qc={qc_on} clip={clip_on} ss={ss_on}"),
        );

        let app_bg = app_c.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            // 1. 截图遮罩面板（活跃会话期间自动延迟至收起后重建）
            if should_continue_macos_screen_rebuild(seq) {
                screenshot::rebuild_macos_overlay_on_screen_change_blocking(&app_bg, ss_on);
            }

            // 2. 快捷记录闲置面板（等待 WindowEvent::Destroyed 落定后再按开关重建，绝不打断可见窗口）
            if qc_on && should_continue_macos_screen_rebuild(seq) {
                let outcome = destroy_idle_panel_and_wait_destroyed(
                    &app_bg,
                    QUICK_CAPTURE_LABEL,
                    quick_capture::destroy_panel_on_main_for_rebuild,
                );
                if matches!(
                    outcome,
                    IdlePanelDestroyOutcome::Destroyed | IdlePanelDestroyOutcome::NotPresent
                ) && should_continue_macos_screen_rebuild(seq)
                    && !is_feature_still_disabled(&app_bg, |c| c.quick_capture_enabled)
                {
                    let _ = ensure_quick_capture_window(&app_bg);
                }
            }

            // 3. 剪贴板晾衣绳闲置面板（等待 WindowEvent::Destroyed 落定后再按开关重建，绝不打断可见窗口）
            if clip_on && should_continue_macos_screen_rebuild(seq) {
                let outcome = destroy_idle_panel_and_wait_destroyed(
                    &app_bg,
                    CLIPBOARD_WINDOW_LABEL,
                    clipboard_macos::destroy_clothesline_panel_on_main,
                );
                if matches!(
                    outcome,
                    IdlePanelDestroyOutcome::Destroyed | IdlePanelDestroyOutcome::NotPresent
                ) && should_continue_macos_screen_rebuild(seq)
                    && !is_feature_still_disabled(&app_bg, |c| c.clipboard_enabled)
                {
                    let _ = ensure_clothesline_window(&app_bg);
                }
            }
        })
        .await;

        if MACOS_SCREEN_CHANGE_SEQ.load(Ordering::Acquire) == seq {
            MACOS_SCREEN_REBUILD_PENDING.store(false, Ordering::Release);
        }
    });
}

/// 根据配置开关延后 1.5 秒在后台按需预热已启用的隐藏浮窗；建窗前后实时核查开关，避免建窗期间关闭造成残留
fn schedule_conditional_prewarm(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(1500)).await;
        let _ = tauri::async_runtime::spawn_blocking(move || {
            let is_enabled = |pick: fn(&AppConfig) -> bool| -> bool {
                app.try_state::<AppRuntime>()
                    .and_then(|rt| rt.config.lock().ok().map(|cfg| pick(&cfg)))
                    .unwrap_or(false)
            };
            if is_enabled(|c| c.quick_capture_enabled) {
                let _ = ensure_quick_capture_window(&app);
                if is_feature_still_disabled(&app, |c| c.quick_capture_enabled) {
                    destroy_quick_capture_window(&app, |a| {
                        is_feature_still_disabled(a, |c| c.quick_capture_enabled)
                    });
                }
            }
            if is_enabled(|c| c.clipboard_enabled) {
                let _ = ensure_clothesline_window(&app);
                if is_feature_still_disabled(&app, |c| c.clipboard_enabled) {
                    destroy_clothesline_window(&app, |a| {
                        is_feature_still_disabled(a, |c| c.clipboard_enabled)
                    });
                }
            }
            if is_enabled(|c| c.screenshot_enabled) {
                let _ = ensure_screenshot_overlay_window(&app);
                if is_feature_still_disabled(&app, |c| c.screenshot_enabled) {
                    destroy_screenshot_overlay_window(&app, |a| {
                        is_feature_still_disabled(a, |c| c.screenshot_enabled)
                    });
                }
            }
        })
        .await;
    });
}

/// 统一处理单个隐藏浮窗开关变更：开启时后台异步预热并在建窗后复查开关；关闭时先立即隐藏，延迟 40ms 后在主线程二次核查再安全销毁
fn sync_single_prewarmed_window(
    app: &AppHandle,
    enabled: bool,
    ensure_fn: fn(&AppHandle),
    hide_fn: fn(&AppHandle),
    destroy_fn: fn(&AppHandle, fn(&AppConfig) -> bool),
    config_flag: fn(&AppConfig) -> bool,
) {
    let app_c = app.clone();
    if enabled {
        tauri::async_runtime::spawn_blocking(move || {
            ensure_fn(&app_c);
            // 后台建窗耗时可能超过 40ms：建窗完成后立即复查开关，若已被用户关闭则及时销毁回收
            if is_feature_still_disabled(&app_c, config_flag) {
                destroy_fn(&app_c, config_flag);
            }
        });
    } else {
        hide_fn(&app_c);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(40)).await;
            destroy_fn(&app_c, config_flag);
        });
    }
}

/// 核查配置中指定功能开关是否仍处于关闭态（供主线程销毁闭包内实时复核）
fn is_feature_still_disabled(app: &AppHandle, config_flag: fn(&AppConfig) -> bool) -> bool {
    app.try_state::<AppRuntime>()
        .and_then(|rt| rt.config.lock().ok().map(|cfg| !config_flag(&cfg)))
        .unwrap_or(false)
}

/// 响应功能开关变化：关闭时先隐藏再延迟 40ms 二次核查后安全销毁闲置隐藏窗，重开时后台异步预热
fn sync_prewarmed_hidden_windows(
    app: &AppHandle,
    prev: &GlobalShortcutsSpec,
    next: &GlobalShortcutsSpec,
) {
    if prev.quick_capture.1 != next.quick_capture.1
        || prev.clipboard.1 != next.clipboard.1
        || prev.screenshot.1 != next.screenshot.1
    {
        hotkey_diag::log_event(
            "PREWARM_SYNC",
            &format!(
                "qc={}->{} cb={}->{} ss={}->{}",
                prev.quick_capture.1,
                next.quick_capture.1,
                prev.clipboard.1,
                next.clipboard.1,
                prev.screenshot.1,
                next.screenshot.1
            ),
        ); // [DEBUG-hk91]
    }
    if prev.quick_capture.1 != next.quick_capture.1 {
        sync_single_prewarmed_window(
            app,
            next.quick_capture.1,
            |a| {
                let _ = ensure_quick_capture_window(a);
            },
            |a| {
                let _ = hide_quick_capture_window(a);
            },
            |a, flag| {
                destroy_quick_capture_window(a, move |app_inner| {
                    is_feature_still_disabled(app_inner, flag)
                });
            },
            |c| c.quick_capture_enabled,
        );
    }

    if prev.clipboard.1 != next.clipboard.1 {
        sync_single_prewarmed_window(
            app,
            next.clipboard.1,
            |a| {
                let _ = ensure_clothesline_window(a);
            },
            |a| {
                let _ = hide_clothesline_window(a);
            },
            |a, flag| {
                destroy_clothesline_window(a, move |app_inner| {
                    is_feature_still_disabled(app_inner, flag)
                });
            },
            |c| c.clipboard_enabled,
        );
    }

    if prev.screenshot.1 != next.screenshot.1 {
        sync_single_prewarmed_window(
            app,
            next.screenshot.1,
            |a| {
                let _ = ensure_screenshot_overlay_window(a);
            },
            |a| {
                hide_screenshot_overlay(a, true);
            },
            |a, flag| {
                destroy_screenshot_overlay_window(a, move |app_inner| {
                    is_feature_still_disabled(app_inner, flag)
                });
            },
            |c| c.screenshot_enabled,
        );
    }
}

fn read_shortcuts_spec(cfg: &AppConfig) -> GlobalShortcutsSpec {
    GlobalShortcutsSpec {
        quick_capture: (cfg.quick_capture_shortcut.clone(), cfg.quick_capture_enabled),
        sticky: (cfg.sticky_shortcut.clone(), cfg.sticky_shortcut_enabled),
        clipboard: (cfg.clipboard_shortcut.clone(), cfg.clipboard_enabled),
        screenshot: (cfg.screenshot_shortcut.clone(), cfg.screenshot_enabled),
    }
}

/// 非阻塞读取当前配置中的四组全局快捷键规格，供 [DEBUG-hk91] 托盘诊断快照只读查询（锁忙时返回 None 避免阻塞主线程）
pub(crate) fn current_shortcuts_spec(app: &AppHandle) -> Option<GlobalShortcutsSpec> {
    app.try_state::<AppRuntime>()
        .and_then(|rt| rt.config.try_lock().ok().map(|cfg| read_shortcuts_spec(&cfg)))
}

pub fn trigger_clipboard_from_shortcut(app: &AppHandle) {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(cb) = app_handle.try_state::<Arc<ClipboardRuntime>>() {
            if let Err(err) = cb.toggle_window(&app_handle) {
                hotkey_diag::log_event("ACTION_CLIPBOARD_ERR", &err); // [DEBUG-hk91]
                eprintln!("[Anchor] Failed to toggle clipboard clothesline: {err}");
            }
        }
    });
}

pub fn trigger_screenshot_from_shortcut(app: &AppHandle) {
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(err) = start_screenshot_blocking(&app_handle) {
            hotkey_diag::log_event("ACTION_SCREENSHOT_ERR", &err); // [DEBUG-hk91]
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

/// 解码前端通过 `encodeURIComponent` 编码的 IPC 请求头字符串（零额外依赖）
fn decode_percent_utf8(input: &str) -> Result<String, String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err("IPC 请求头百分号编码不完整".to_string());
            }
            let hi = (bytes[i + 1] as char)
                .to_digit(16)
                .ok_or_else(|| "IPC 请求头百分号编码非法".to_string())?;
            let lo = (bytes[i + 2] as char)
                .to_digit(16)
                .ok_or_else(|| "IPC 请求头百分号编码非法".to_string())?;
            out.push(((hi << 4) | lo) as u8);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|e| format!("IPC 请求头 UTF-8 解码失败：{e}"))
}

/// 读取原生二进制 IPC 请求中的原始字节载荷（拒绝 JSON 文本回退以防内存膨胀）
fn extract_raw_ipc_bytes(request: &tauri::ipc::Request<'_>) -> Result<Vec<u8>, String> {
    match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => Ok(bytes.clone()),
        tauri::ipc::InvokeBody::Json(_) => {
            Err("该接口仅接受原始二进制载荷（Uint8Array / ArrayBuffer）".to_string())
        }
    }
}

/// 读取并解码指定名称的 IPC 请求头
fn extract_decoded_header(
    request: &tauri::ipc::Request<'_>,
    name: &str,
) -> Result<String, String> {
    let raw = request
        .headers()
        .get(name)
        .ok_or_else(|| format!("缺少必要请求头：{name}"))?
        .to_str()
        .map_err(|e| format!("请求头 {name} 含非法字符：{e}"))?;
    decode_percent_utf8(raw)
}

/// 校验原生二进制截图载荷非空且未超限（与剪贴板图片 20 MB 上限对齐）
fn validate_screenshot_png_bytes(bytes: &[u8]) -> Result<(), String> {
    if bytes.is_empty() {
        return Err("截图图片内容为空".to_string());
    }
    if bytes.len() > MAX_CLIPBOARD_IMAGE_BYTES {
        return Err("截图图片超过 20 MB 上限".to_string());
    }
    Ok(())
}

/// 通过原生二进制 IPC 接收截图 PNG 原始字节并异步写入系统剪贴板与历史记录
#[tauri::command]
async fn complete_screenshot_copy_cmd(
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let bytes = extract_raw_ipc_bytes(&request)?;
    validate_screenshot_png_bytes(&bytes)?;
    tauri::async_runtime::spawn_blocking(move || complete_screenshot_copy(&app, &bytes))
        .await
        .map_err(|e| format!("Failed to copy screenshot: {e}"))?
}

#[tauri::command]
fn copy_screenshot_color_cmd(app: AppHandle, hex_color: String) -> Result<(), String> {
    copy_screenshot_color(&app, &hex_color)
}

/// 通过原生二进制 IPC 接收截图 PNG 原始字节并弹出系统保存对话框异步落盘
#[tauri::command]
async fn save_screenshot_file_cmd(
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<Option<String>, String> {
    let bytes = extract_raw_ipc_bytes(&request)?;
    validate_screenshot_png_bytes(&bytes)?;
    tauri::async_runtime::spawn_blocking(move || save_screenshot_file_blocking(&app, &bytes))
        .await
        .map_err(|e| format!("Failed to save screenshot file: {e}"))?
}

/// 通过原生二进制 IPC 接收截图 PNG 原始字节与逻辑几何头信息，创建屏幕置顶贴图窗
#[tauri::command]
async fn pin_screenshot_cmd(
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<ScreenPinMeta, String> {
    let bytes = extract_raw_ipc_bytes(&request)?;
    validate_screenshot_png_bytes(&bytes)?;
    let width: u32 = extract_decoded_header(&request, "x-width")?
        .parse()
        .map_err(|_| "无效的贴图宽度参数".to_string())?;
    let height: u32 = extract_decoded_header(&request, "x-height")?
        .parse()
        .map_err(|_| "无效的贴图高度参数".to_string())?;
    if width == 0 || height == 0 {
        return Err("贴图像素尺寸必须大于 0".to_string());
    }
    let rect_json = extract_decoded_header(&request, "x-rect")?;
    let rect: LogicalRect = serde_json::from_str(&rect_json)
        .map_err(|e| format!("解析贴图逻辑坐标失败：{e}"))?;
    if !rect.x.is_finite()
        || !rect.y.is_finite()
        || !rect.width.is_finite()
        || !rect.height.is_finite()
        || rect.width <= 0.0
        || rect.height <= 0.0
    {
        return Err("贴图逻辑坐标参数无效".to_string());
    }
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

/// 异步读取屏幕贴图原始 PNG 字节流并以二进制响应返回前端
#[tauri::command]
async fn read_pin_image_cmd(
    app: AppHandle,
    pin_id: String,
) -> Result<tauri::ipc::Response, String> {
    let ss = app
        .try_state::<Arc<ScreenshotRuntime>>()
        .ok_or_else(|| "ScreenshotRuntime not initialized".to_string())?
        .inner()
        .clone();
    let bytes = tauri::async_runtime::spawn_blocking(move || ss.read_pin_bytes(&pin_id))
        .await
        .map_err(|e| format!("Failed to read pin image: {e}"))??;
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

/// 异步将屏幕贴图原图复制回系统剪贴板并记录剪贴板历史
#[tauri::command]
async fn copy_pin_image_cmd(app: AppHandle, pin_id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || copy_pin_image(&app, &pin_id))
        .await
        .map_err(|e| format!("Failed to copy pin image: {e}"))?
}

#[tauri::command]
async fn save_pin_image_cmd(app: AppHandle, pin_id: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || save_pin_image_blocking(&app, &pin_id))
        .await
        .map_err(|e| format!("Failed to save pin image: {e}"))?
}

/// 异步在屏幕贴图窗口上弹出原生系统右键菜单
#[tauri::command]
async fn show_pin_context_menu_cmd(
    app: AppHandle,
    pin_id: String,
    opacity: f64,
    lang: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        show_pin_context_menu(&app, &pin_id, opacity, &lang)
    })
    .await
    .map_err(|e| format!("Failed to show pin context menu: {e}"))?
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

/// 异步读取剪贴板缓存图片或来源图标原始字节流
#[tauri::command]
async fn read_clipboard_asset_cmd(
    app: AppHandle,
    rel_path: String,
) -> Result<tauri::ipc::Response, String> {
    let cb = app
        .try_state::<Arc<ClipboardRuntime>>()
        .ok_or_else(|| "Clipboard runtime not initialized".to_string())?
        .inner()
        .clone();
    let bytes = tauri::async_runtime::spawn_blocking(move || cb.read_asset_bytes(&rel_path))
        .await
        .map_err(|e| format!("Failed to read clipboard asset: {e}"))??;
    Ok(tauri::ipc::Response::new(bytes))
}

/// 按需异步读取剪贴板条目的完整文本内容（供外置大文本预览弹窗加载全文）
#[tauri::command]
async fn read_clipboard_item_text_cmd(
    app: AppHandle,
    id: String,
) -> Result<String, String> {
    let cb = app
        .try_state::<Arc<ClipboardRuntime>>()
        .ok_or_else(|| "Clipboard runtime not initialized".to_string())?
        .inner()
        .clone();
    tauri::async_runtime::spawn_blocking(move || cb.read_item_full_text(&id))
        .await
        .map_err(|e| format!("Failed to read clipboard item text: {e}"))?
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

/// 异步重置 macOS 指定 TCC 权限：执行前先跨窗口刷盘全部便签与主窗草稿，防止重置屏幕录制权限被系统强杀导致丢稿
#[tauri::command]
async fn reset_macos_permission_cmd(app: AppHandle, kind: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        flush_windows_blocking(&app, true, 1200);
        permissions::reset_macos_permission(&kind)
    })
    .await
    .map_err(|e| format!("Failed to reset macOS permission: {e}"))?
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

    let updated_cfg = {
        let mut guard = state.config.lock().unwrap();
        guard.quick_capture_shortcut = trimmed;
        guard.quick_capture_enabled = enabled;
        save_app_config(&state.config_path, &guard)?;
        guard.clone()
    };
    sync_prewarmed_hidden_windows(&app, &prev, &next);
    Ok(updated_cfg)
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

    let updated_cfg = {
        let mut guard = state.config.lock().unwrap();
        guard.clipboard_shortcut = trimmed;
        guard.clipboard_enabled = enabled;
        save_app_config(&state.config_path, &guard)?;
        guard.clone()
    };
    // 释放配置锁后再同步剪贴板运行态策略与预热窗口，缩短持锁粒度
    if let Some(cb) = app.try_state::<Arc<ClipboardRuntime>>() {
        cb.sync_policy(
            &app,
            ClipboardPolicy {
                enabled: updated_cfg.clipboard_enabled,
                retention: updated_cfg.clipboard_retention.clone(),
                max_size_mb: updated_cfg.clipboard_max_size_mb,
                ignored_apps: updated_cfg.clipboard_ignored_apps.clone(),
            },
        );
    }
    sync_prewarmed_hidden_windows(&app, &prev, &next);
    Ok(updated_cfg)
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

    let updated_cfg = {
        let mut guard = state.config.lock().unwrap();
        guard.screenshot_shortcut = trimmed;
        guard.screenshot_enabled = enabled;
        save_app_config(&state.config_path, &guard)?;
        guard.clone()
    };
    sync_prewarmed_hidden_windows(&app, &prev, &next);
    Ok(updated_cfg)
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
async fn delete_translation_lang_pack_cmd(
    app: AppHandle,
    lang: String,
) -> Result<(), String> {
    let tr = app
        .try_state::<Arc<TranslateRuntime>>()
        .ok_or_else(|| "TranslateRuntime not initialized".to_string())?
        .inner()
        .clone();
    tr.delete_lang_pack(&lang).await?;
    let _ = app.emit("translate://pack-changed", lang);
    Ok(())
}

/// 异步读取离线翻译语言包模型或 WASM 运行时资产二进制流
#[tauri::command]
async fn read_translation_asset_cmd(
    app: AppHandle,
    rel_path: String,
) -> Result<tauri::ipc::Response, String> {
    let tr = app
        .try_state::<Arc<TranslateRuntime>>()
        .ok_or_else(|| "TranslateRuntime not initialized".to_string())?
        .inner()
        .clone();
    let bytes = tauri::async_runtime::spawn_blocking(move || tr.read_asset_bytes(&rel_path))
        .await
        .map_err(|e| format!("Failed to read translation asset: {e}"))??;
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

/// 列出全部已挂载外部根及其当前可用性（同时顺带同步外部监听）
#[tauri::command]
fn list_doc_roots_cmd(app: AppHandle, state: State<'_, AppRuntime>) -> Vec<DocRootInfo> {
    let list = {
        let cfg = state.config.lock().unwrap();
        list_doc_roots(&cfg)
    };
    sync_external_watcher_from_config(&app, &state);
    list
}

/// 打开原生选择框挂载外部文件夹或单个 Markdown 文件（传 `relocate_id` 时执行重新定位）
#[tauri::command]
async fn pick_doc_root_cmd(
    app: AppHandle,
    kind: String,
    relocate_id: Option<String>,
) -> Result<Option<PickDocRootResult>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let picked: Option<PathBuf> = if kind == "file" {
            app.dialog()
                .file()
                .add_filter("Markdown", &["md", "markdown"])
                .blocking_pick_file()
                .map(|fp| PathBuf::from(fp.to_string()))
        } else {
            app.dialog()
                .file()
                .blocking_pick_folder()
                .map(|fp| PathBuf::from(fp.to_string()))
        };
        let Some(target_path) = picked else {
            return Ok(None);
        };
        let state = app.state::<AppRuntime>();
        let (res, before_roots) = {
            let _guard = state.shard_lock.lock().unwrap();
            let mut cfg = state.config.lock().unwrap();
            let before = cfg.doc_roots.clone();
            let out = if let Some(ref rid) = relocate_id {
                relocate_doc_root(&mut cfg, rid, &target_path)?
            } else if kind == "file" {
                mount_file_root(&mut cfg, &target_path)?
            } else {
                mount_folder_root(&mut cfg, &target_path)?
            };
            if cfg.doc_roots != before {
                save_app_config(&state.config_path, &cfg)?;
            }
            (out, before)
        };
        cleanup_absorbed_file_roots(&app, &before_roots, &res.absorbed_file_roots);
        sync_external_watcher_from_config(&app, &state);
        Ok(Some(res))
    })
    .await
    .map_err(|e| format!("打开外部文件夹/文件失败: {e}"))?
}

/// 从侧栏移除已挂载外部根（绝不删除用户文件；同步摘除监听、清理内存搜索索引与本机历史桶）
#[tauri::command]
fn unmount_doc_root_cmd(
    app: AppHandle,
    id: String,
    state: State<'_, AppRuntime>,
) -> Result<bool, String> {
    let removed = {
        let _guard = state.shard_lock.lock().unwrap();
        let mut cfg = state.config.lock().unwrap();
        let rem = unmount_doc_root(&mut cfg, &id);
        if rem.is_some() {
            save_app_config(&state.config_path, &cfg)?;
        }
        rem
    };
    if let Some(ref root_cfg) = removed {
        cleanup_removed_external_root(&app, root_cfg);
        sync_external_watcher_from_config(&app, &state);
        return Ok(true);
    }
    Ok(false)
}

/// 将已挂载的单文件根升级挂载为其所在父文件夹（后端自主解析父目录，前端不传路径）
#[tauri::command]
fn mount_doc_root_parent_cmd(
    app: AppHandle,
    id: String,
    state: State<'_, AppRuntime>,
) -> Result<PickDocRootResult, String> {
    let (res, before_roots) = {
        let _guard = state.shard_lock.lock().unwrap();
        let mut cfg = state.config.lock().unwrap();
        let before = cfg.doc_roots.clone();
        let out = mount_file_root_parent(&mut cfg, &id)?;
        save_app_config(&state.config_path, &cfg)?;
        (out, before)
    };
    cleanup_absorbed_file_roots(&app, &before_roots, &res.absorbed_file_roots);
    sync_external_watcher_from_config(&app, &state);
    Ok(res)
}

/// 前端就绪后领取冷启动期间收到的系统级打开路径（并标记前端可接收运行期 `app://open-paths` 事件）
#[tauri::command]
async fn take_pending_open_paths_cmd(app: AppHandle) -> Result<Vec<SystemOpenPathResult>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let pending = app.state::<PendingOpenPathsState>();
        let paths = pending.mark_ready_and_drain();
        if paths.is_empty() {
            return Ok(Vec::new());
        }
        open_paths_in_runtime(&app, &paths)
    })
    .await
    .map_err(|e| format!("处理冷启动打开路径失败: {e}"))?
}

/// 将桌面原生拖入外部工作区或主画布的本地路径直接原地挂载为外部根（绝不复制到工作区目录）
#[tauri::command]
async fn open_doc_paths_cmd(
    app: AppHandle,
    paths: Vec<String>,
) -> Result<Vec<SystemOpenPathResult>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path_bufs: Vec<PathBuf> = paths
            .into_iter()
            .map(|p| PathBuf::from(p.trim()))
            .filter(|p| !p.as_os_str().is_empty())
            .collect();
        if path_bufs.is_empty() {
            return Ok(Vec::new());
        }
        open_paths_in_runtime(&app, &path_bufs)
    })
    .await
    .map_err(|e| format!("打开外部路径失败: {e}"))?
}

/// 读取外部文档引用的本地图片（原生二进制帧：`[mime_len_u8, mime_utf8..., raw_bytes...]`）
#[tauri::command]
async fn read_doc_asset_cmd(
    app: AppHandle,
    root_id: String,
    doc_rel_path: String,
    src: String,
) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntime>();
        let resolved = resolve_runtime_doc_root(&state, Some(&root_id))?;
        let (bytes, mime) = read_external_doc_asset(&resolved, &doc_rel_path, &src)?;
        let mime_bytes = mime.as_bytes();
        let mut frame = Vec::with_capacity(1 + mime_bytes.len() + bytes.len());
        frame.push(mime_bytes.len() as u8);
        frame.extend_from_slice(mime_bytes);
        frame.extend_from_slice(&bytes);
        Ok(tauri::ipc::Response::new(frame))
    })
    .await
    .map_err(|e| format!("读取文档本地图片失败: {e}"))?
}

/// 通过原生二进制通道将图片写入外部文档同名 `.assets/` 目录并返回相对路径
#[tauri::command]
async fn save_doc_asset_bytes_cmd(
    request: tauri::ipc::Request<'_>,
    state: State<'_, AppRuntime>,
) -> Result<String, String> {
    let bytes = extract_raw_ipc_bytes(&request)?;
    let root_id = extract_decoded_header(&request, "x-root-id")?;
    let doc_rel_path = extract_decoded_header(&request, "x-doc-rel-path")?;
    let file_name = extract_decoded_header(&request, "x-file-name")?;
    let resolved = resolve_runtime_doc_root(&state, Some(&root_id))?;
    let tracker = state.tracker.clone();
    tauri::async_runtime::spawn_blocking(move || {
        save_external_doc_asset_bytes(&resolved, &doc_rel_path, &file_name, &bytes, &tracker)
    })
    .await
    .map_err(|e| format!("保存外部文档图片失败: {e}"))?
}

/// 从本地路径复制图片至外部文档同名 `.assets/` 目录并返回相对路径（只复制、不删除源文件）
#[tauri::command]
async fn import_doc_asset_path_cmd(
    app: AppHandle,
    root_id: String,
    doc_rel_path: String,
    src_path: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntime>();
        let resolved = resolve_runtime_doc_root(&state, Some(&root_id))?;
        let expanded_src = doc_roots::expand_user_tilde_path(&src_path)?;
        import_external_doc_asset_path(
            &resolved,
            &doc_rel_path,
            &expanded_src,
            &state.tracker,
        )
    })
    .await
    .map_err(|e| format!("导入外部文档图片失败: {e}"))?
}

#[tauri::command]
async fn list_docs_tree_cmd(
    app: AppHandle,
    root_id: Option<String>,
) -> Result<Vec<DocEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntime>();
        let resolved = resolve_runtime_doc_root(&state, root_id.as_deref())?;
        let (entries, truncated) = list_docs_tree_in_root(&resolved)?;
        if truncated {
            if let Some(rid) = resolved.root_id() {
                let _ = app.emit("docs://external-root-truncated", rid.to_string());
            }
        }
        Ok(entries)
    })
    .await
    .map_err(|e| format!("读取知识库目录失败: {e}"))?
}

#[tauri::command]
fn read_doc_file_cmd(
    rel_path: String,
    root_id: Option<String>,
    state: State<'_, AppRuntime>,
) -> Result<DocFileContent, String> {
    let resolved = resolve_runtime_doc_root(&state, root_id.as_deref())?;
    read_doc_file_in_root(&resolved, &rel_path)
}

/// 异步读取知识库内 PDF 文件二进制流（零 Base64 膨胀）
#[tauri::command]
async fn read_doc_pdf_bytes_cmd(
    rel_path: String,
    root_id: Option<String>,
    state: State<'_, AppRuntime>,
) -> Result<tauri::ipc::Response, String> {
    let resolved = resolve_runtime_doc_root(&state, root_id.as_deref())?;
    let bytes =
        tauri::async_runtime::spawn_blocking(move || read_doc_pdf_bytes_in_root(&resolved, &rel_path))
            .await
            .map_err(|e| format!("Failed to read PDF file: {e}"))??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn write_doc_file_cmd(
    app: AppHandle,
    rel_path: String,
    content: String,
    force_snapshot: Option<bool>,
    root_id: Option<String>,
    state: State<'_, AppRuntime>,
) -> Result<DocFileContent, String> {
    let resolved = resolve_runtime_doc_root(&state, root_id.as_deref())?;
    let is_external = resolved.is_external();
    let saved = {
        let _guard = state.shard_lock.lock().unwrap();
        write_doc_file_in_root(&resolved, &rel_path, &content, &state.tracker)?
    };
    if let Ok(cache_dir) = app.path().app_cache_dir() {
        record_doc_history_snapshot_in_root(
            &cache_dir,
            &resolved,
            &saved.rel_path,
            &saved.content,
            force_snapshot.unwrap_or(false),
        );
    }
    if !is_external {
        if let Some(mobile) = app.try_state::<MobileServerState>() {
            mobile.broadcast_external_change("docs");
        }
    }
    Ok(saved)
}

#[tauri::command]
fn create_doc_folder_cmd(
    app: AppHandle,
    rel_path: String,
    root_id: Option<String>,
    state: State<'_, AppRuntime>,
) -> Result<DocEntry, String> {
    let resolved = resolve_runtime_doc_root(&state, root_id.as_deref())?;
    let is_external = resolved.is_external();
    let entry = {
        let _guard = state.shard_lock.lock().unwrap();
        create_doc_folder_in_root(&resolved, &rel_path, &state.tracker)?
    };
    if !is_external {
        if let Some(mobile) = app.try_state::<MobileServerState>() {
            mobile.broadcast_external_change("docs");
        }
    }
    Ok(entry)
}

/// 异步重命名/移动知识库文档或文件夹（工作区同步改全库入链；外部根按 Typora 规则可选连带移动 `.assets/`）
#[tauri::command]
async fn rename_doc_entry_cmd(
    app: AppHandle,
    old_rel_path: String,
    new_rel_path: String,
    root_id: Option<String>,
    move_assets: Option<bool>,
) -> Result<String, String> {
    let app_for_task = app.clone();
    let root_id_for_emit = root_id.clone();
    let (renamed, rewritten_paths, is_external) = tauri::async_runtime::spawn_blocking(move || {
        let state = app_for_task.state::<AppRuntime>();
        let resolved = resolve_runtime_doc_root(&state, root_id.as_deref())?;
        let is_ext = resolved.is_external();
        let rename_res = {
            let _guard = state.shard_lock.lock().unwrap();
            let res = rename_doc_entry_in_root(
                &resolved,
                &old_rel_path,
                &new_rel_path,
                move_assets.unwrap_or(false),
                &state.tracker,
            )?;
            // 单文件根原地重命名时同步更新配置中的路径并保留原 rootId
            if let ResolvedDocRoot::ExternalFile {
                ref id,
                ref parent_dir,
                ..
            } = resolved
            {
                let mut cfg = state.config.lock().unwrap();
                if let Some(entry) = cfg.doc_roots.iter_mut().find(|r| r.id == *id) {
                    entry.path = parent_dir
                        .join(&res.new_rel_path)
                        .to_string_lossy()
                        .to_string();
                    let _ = save_app_config(&state.config_path, &cfg);
                }
            }
            res
        };
        if matches!(resolved, ResolvedDocRoot::ExternalFile { .. }) {
            sync_external_watcher_from_config(&app_for_task, &state);
        }
        if let Ok(cache_dir) = app_for_task.path().app_cache_dir() {
            let moved_docs: Vec<String> = if matches!(resolved, ResolvedDocRoot::ExternalFile { .. }) {
                vec![rename_res.new_rel_path.clone()]
            } else {
                list_docs_tree_in_root(&resolved)
                    .map(|(entries, _)| entries)
                    .unwrap_or_default()
                    .into_iter()
                    .filter(|e| !e.is_dir && (e.rel_path.to_lowercase().ends_with(".md") || e.rel_path.to_lowercase().ends_with(".markdown")))
                    .map(|e| e.rel_path)
                    .collect()
            };
            migrate_doc_history_on_rename_in_root(
                &cache_dir,
                &resolved,
                &old_rel_path,
                &rename_res.new_rel_path,
                &moved_docs,
            );
        }
        Ok::<(String, Vec<String>, bool), String>((
            rename_res.new_rel_path,
            rename_res.rewritten_paths,
            is_ext,
        ))
    })
    .await
    .map_err(|e| format!("Failed to rename doc entry: {e}"))??;
    if !rewritten_paths.is_empty() {
        // 外部根路径拼装为前端虚拟路径，便于已打开文档即时热刷
        let emit_paths: Vec<String> = match root_id_for_emit.as_deref() {
            Some(rid) if !rid.trim().is_empty() => rewritten_paths
                .iter()
                .map(|p| format!(".ext/{rid}/{p}"))
                .collect(),
            _ => rewritten_paths,
        };
        let _ = app.emit("docs:links-rewritten", &emit_paths);
    }
    if !is_external {
        if let Some(mobile) = app.try_state::<MobileServerState>() {
            mobile.broadcast_external_change("docs");
        }
    }
    Ok(renamed)
}

#[tauri::command]
fn delete_doc_entry_cmd(
    app: AppHandle,
    rel_path: String,
    root_id: Option<String>,
    state: State<'_, AppRuntime>,
) -> Result<(), String> {
    let resolved = resolve_runtime_doc_root(&state, root_id.as_deref())?;
    let is_external = resolved.is_external();
    let mut removed_single_root: Option<doc_roots::DocRootConfig> = None;
    {
        let _guard = state.shard_lock.lock().unwrap();
        delete_doc_entry_in_root(&resolved, &rel_path, &state.tracker)?;
        // 单文件根被删至回收站后自动从侧栏移除
        if let ResolvedDocRoot::ExternalFile { ref id, .. } = resolved {
            let mut cfg = state.config.lock().unwrap();
            removed_single_root = unmount_doc_root(&mut cfg, id);
            if removed_single_root.is_some() {
                let _ = save_app_config(&state.config_path, &cfg);
            }
        }
    }
    if let Some(ref rem) = removed_single_root {
        cleanup_removed_external_root(&app, rem);
        sync_external_watcher_from_config(&app, &state);
    }
    if !is_external {
        if let Some(mobile) = app.try_state::<MobileServerState>() {
            mobile.broadcast_external_change("docs");
        }
    }
    Ok(())
}

#[tauri::command]
async fn import_md_files_cmd(
    app: AppHandle,
    target_dir_rel_path: String,
    root_id: Option<String>,
) -> Result<Vec<DocEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntime>();
        let resolved = resolve_runtime_doc_root(&state, root_id.as_deref())?;
        if matches!(resolved, ResolvedDocRoot::ExternalFile { .. }) {
            return Err("单文件模式下不支持导入其他文档".to_string());
        }
        let picked = app
            .dialog()
            .file()
            .add_filter("Markdown & PDF", &["md", "markdown", "pdf"])
            .blocking_pick_files();
        let Some(files) = picked else {
            return Ok(vec![]);
        };
        let is_external = resolved.is_external();
        let mut imported = Vec::new();
        {
            let _guard = state.shard_lock.lock().unwrap();
            for fp in files {
                let src = PathBuf::from(fp.to_string());
                if let Ok(entry) =
                    import_md_file_in_root(&resolved, &src, &target_dir_rel_path, &state.tracker)
                {
                    imported.push(entry);
                }
            }
        }
        if !imported.is_empty() && !is_external {
            if let Some(mobile) = app.try_state::<MobileServerState>() {
                mobile.broadcast_external_change("docs");
            }
        }
        Ok(imported)
    })
    .await
    .map_err(|e| format!("Failed to import markdown files: {e}"))?
}

#[tauri::command]
async fn import_md_folder_cmd(
    app: AppHandle,
    target_dir_rel_path: String,
    root_id: Option<String>,
) -> Result<Option<FolderImportResult>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntime>();
        let resolved = resolve_runtime_doc_root(&state, root_id.as_deref())?;
        if matches!(resolved, ResolvedDocRoot::ExternalFile { .. }) {
            return Err("单文件模式下不支持导入文件夹".to_string());
        }
        let picked = app.dialog().file().blocking_pick_folder();
        let Some(folder) = picked else {
            return Ok(None);
        };
        let is_external = resolved.is_external();
        let src = PathBuf::from(folder.to_string());
        let res = {
            let _guard = state.shard_lock.lock().unwrap();
            import_md_folder_in_root(&resolved, &src, &target_dir_rel_path, &state.tracker)?
        };
        if !res.imported_docs.is_empty() && !is_external {
            if let Some(mobile) = app.try_state::<MobileServerState>() {
                mobile.broadcast_external_change("docs");
            }
        }
        Ok(Some(res))
    })
    .await
    .map_err(|e| format!("Failed to import markdown folder: {e}"))?
}

/// 异步批量导入外部拖入的 Markdown 文档与文件夹至知识库指定目录
#[tauri::command]
async fn import_doc_paths_cmd(
    app: AppHandle,
    paths: Vec<String>,
    target_dir_rel_path: String,
    root_id: Option<String>,
) -> Result<PathsImportResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntime>();
        let resolved = resolve_runtime_doc_root(&state, root_id.as_deref())?;
        let is_external = resolved.is_external();
        let sources: Vec<PathBuf> = paths
            .into_iter()
            .map(|p| PathBuf::from(p.trim()))
            .filter(|p| !p.as_os_str().is_empty())
            .collect();
        let res = {
            let _guard = state.shard_lock.lock().unwrap();
            import_doc_paths_in_root(&resolved, &sources, &target_dir_rel_path, &state.tracker)?
        };
        if !res.imported_docs.is_empty() && !is_external {
            if let Some(mobile) = app.try_state::<MobileServerState>() {
                mobile.broadcast_external_change("docs");
            }
        }
        Ok(res)
    })
    .await
    .map_err(|e| format!("Failed to import doc paths: {e}"))?
}

/// 通过系统原生保存对话框导出全量 JSON 备份文件；用户取消时返回 None
#[tauri::command]
async fn export_json_backup_cmd(
    app: AppHandle,
    default_name: String,
    content: String,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let trimmed = default_name.trim();
        let file_name = if trimmed.is_empty() {
            "anchor-backup.json".to_string()
        } else if trimmed.to_lowercase().ends_with(".json") {
            trimmed.to_string()
        } else {
            format!("{trimmed}.json")
        };
        let picked = app
            .dialog()
            .file()
            .set_file_name(&file_name)
            .add_filter("JSON", &["json"])
            .blocking_save_file();
        let Some(dest) = picked else {
            return Ok(None);
        };
        let dest_path = PathBuf::from(dest.to_string());
        storage::atomic_write_text(&dest_path, &content)?;
        Ok(Some(dest_path.to_string_lossy().to_string()))
    })
    .await
    .map_err(|e| format!("Failed to export JSON backup: {e}"))?
}

#[tauri::command]
async fn export_doc_file_cmd(
    app: AppHandle,
    rel_path: String,
    root_id: Option<String>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntime>();
        let resolved = resolve_runtime_doc_root(&state, root_id.as_deref())?;
        let file = read_doc_file_in_root(&resolved, &rel_path)?;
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
            .add_filter("Markdown", &["md", "markdown"])
            .blocking_save_file();
        let Some(dest) = picked else {
            return Ok(None);
        };
        let dest_path = PathBuf::from(dest.to_string());
        storage::atomic_write_text(&dest_path, &file.content)?;
        Ok(Some(dest_path.to_string_lossy().to_string()))
    })
    .await
    .map_err(|e| format!("Failed to export doc file: {e}"))?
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
    let app_for_dialog = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app_for_dialog
            .dialog()
            .file()
            .set_file_name(&pdf_name)
            .add_filter("PDF", &["pdf"])
            .blocking_save_file()
            .map(|dest| PathBuf::from(dest.to_string()))
    })
    .await
    .map_err(|e| format!("Failed to open PDF save dialog: {e}"))?;
    let Some(mut dest_path) = picked else {
        return Ok(None);
    };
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

/// 异步导出单文件自包含 HTML 文档（原生保存对话框 + 原子落盘）
#[tauri::command]
async fn export_doc_html_cmd(
    app: AppHandle,
    default_name: String,
    html: String,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let trimmed = default_name.trim();
        let file_name = if trimmed.is_empty() {
            "document.html".to_string()
        } else if trimmed.to_lowercase().ends_with(".html") {
            trimmed.to_string()
        } else {
            format!("{trimmed}.html")
        };
        let picked = app
            .dialog()
            .file()
            .set_file_name(&file_name)
            .add_filter("HTML", &["html", "htm"])
            .blocking_save_file();
        let Some(dest) = picked else {
            return Ok(None);
        };
        let mut dest_path = PathBuf::from(dest.to_string());
        if dest_path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| !e.eq_ignore_ascii_case("html") && !e.eq_ignore_ascii_case("htm"))
            .unwrap_or(true)
        {
            dest_path.set_extension("html");
        }
        storage::atomic_write_text(&dest_path, &html)?;
        Ok(Some(dest_path.to_string_lossy().to_string()))
    })
    .await
    .map_err(|e| format!("Failed to export HTML file: {e}"))?
}

/// 通过原生二进制通道异步保存文档导出的高清长图 PNG
#[tauri::command]
async fn export_doc_png_cmd(
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<Option<String>, String> {
    let bytes = extract_raw_ipc_bytes(&request)?;
    if bytes.is_empty() {
        return Err("导出的图片内容为空".to_string());
    }
    let raw_name = extract_decoded_header(&request, "x-file-name")
        .unwrap_or_else(|_| "document.png".to_string());
    tauri::async_runtime::spawn_blocking(move || {
        let trimmed = raw_name.trim();
        let file_name = if trimmed.is_empty() {
            "document.png".to_string()
        } else if trimmed.to_lowercase().ends_with(".png") {
            trimmed.to_string()
        } else {
            format!("{trimmed}.png")
        };
        let picked = app
            .dialog()
            .file()
            .set_file_name(&file_name)
            .add_filter("PNG Image", &["png"])
            .blocking_save_file();
        let Some(dest) = picked else {
            return Ok(None);
        };
        let mut dest_path = PathBuf::from(dest.to_string());
        if dest_path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| !e.eq_ignore_ascii_case("png"))
            .unwrap_or(true)
        {
            dest_path.set_extension("png");
        }
        storage::atomic_write_bytes(&dest_path, &bytes)?;
        Ok(Some(dest_path.to_string_lossy().to_string()))
    })
    .await
    .map_err(|e| format!("Failed to export PNG image: {e}"))?
}

/// 异步列出单篇知识库文档的本机历史快照列表
#[tauri::command]
async fn list_doc_history_cmd(
    app: AppHandle,
    rel_path: String,
    root_id: Option<String>,
) -> Result<Vec<DocHistoryEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntime>();
        let resolved = resolve_runtime_doc_root(&state, root_id.as_deref())?;
        let cache_dir = app
            .path()
            .app_cache_dir()
            .map_err(|e| format!("无法获取缓存目录: {e}"))?;
        list_doc_history_in_root(&cache_dir, &resolved, &rel_path)
    })
    .await
    .map_err(|e| format!("Failed to list doc history: {e}"))?
}

/// 异步读取单篇文档指定历史快照正文
#[tauri::command]
async fn read_doc_history_cmd(
    app: AppHandle,
    rel_path: String,
    snapshot_id: String,
    root_id: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntime>();
        let resolved = resolve_runtime_doc_root(&state, root_id.as_deref())?;
        let cache_dir = app
            .path()
            .app_cache_dir()
            .map_err(|e| format!("无法获取缓存目录: {e}"))?;
        read_doc_history_snapshot_in_root(&cache_dir, &resolved, &rel_path, &snapshot_id)
    })
    .await
    .map_err(|e| format!("Failed to read doc history snapshot: {e}"))?
}

/// 判断单个 IP 地址是否属于本机环回、内网私有、CGNAT 或链路本地等禁止 SSRF 访问的地址段
fn is_forbidden_ssrf_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => {
            let oct = v4.octets();
            let is_cgnat = oct[0] == 100 && (oct[1] & 0xc0) == 64;
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_unspecified()
                || v4.is_multicast()
                || is_cgnat
        }
        std::net::IpAddr::V6(v6) => {
            if let Some(mapped_v4) = v6.to_ipv4_mapped() {
                return is_forbidden_ssrf_ip(std::net::IpAddr::V4(mapped_v4));
            }
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (v6.segments()[0] & 0xfe00) == 0xfc00
                || (v6.segments()[0] & 0xffc0) == 0xfe80
        }
    }
}

/// 异步校验外部图片下载 URL 并返回已通过 SSRF 校验的公开 SocketAddr 列表（禁止 DNS 解析报错放行，供 resolve_to_addrs 绑定防 DNS 重绑定 TOCTOU）
async fn resolve_verified_public_image_addrs(
    url: &reqwest::Url,
) -> Result<(String, Vec<std::net::SocketAddr>), String> {
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err("仅支持访问 HTTP/HTTPS 协议的网络图片".to_string());
    }
    let Some(host_str_raw) = url.host_str() else {
        return Err("无效的网络图片地址".to_string());
    };
    let host_str = host_str_raw.to_lowercase();
    if host_str.is_empty()
        || host_str == "localhost"
        || host_str.ends_with(".localhost")
        || host_str.ends_with(".local")
        || host_str.ends_with(".internal")
    {
        return Err("禁止访问本机或局域网地址".to_string());
    }
    let port = url.port_or_known_default().unwrap_or(443);
    let clean_host = host_str.trim_matches(['[', ']']);
    if let Ok(ip) = clean_host.parse::<std::net::IpAddr>() {
        if is_forbidden_ssrf_ip(ip) {
            return Err("禁止访问本机或内网 IP 地址".to_string());
        }
        return Ok((
            clean_host.to_string(),
            vec![std::net::SocketAddr::new(ip, port)],
        ));
    }
    let lookup_iter = tokio::net::lookup_host((clean_host, port))
        .await
        .map_err(|_| "网络图片域名解析失败，已安全拦截".to_string())?;
    let mut safe_addrs: Vec<std::net::SocketAddr> = Vec::new();
    for sock in lookup_iter {
        if is_forbidden_ssrf_ip(sock.ip()) {
            return Err("目标域名解析到本机或内网地址，已安全拦截".to_string());
        }
        safe_addrs.push(sock);
    }
    if safe_addrs.is_empty() {
        return Err("网络图片域名未返回有效公开地址，已安全拦截".to_string());
    }
    Ok((clean_host.to_string(), safe_addrs))
}

/// 根据文件头魔数嗅探真实位图 MIME 类型（防范缺省 Content-Type 或伪装 SVG/HTML 载荷落盘）
fn sniff_bitmap_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 8 && bytes[0..8] == [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A] {
        return Some("image/png");
    }
    if bytes.len() >= 3 && bytes[0..3] == [0xFF, 0xD8, 0xFF] {
        return Some("image/jpeg");
    }
    if bytes.len() >= 6 && (&bytes[0..6] == b"GIF87a" || &bytes[0..6] == b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.len() >= 2 && &bytes[0..2] == b"BM" {
        return Some("image/bmp");
    }
    None
}

/// 统一安全流式下载外部公开 HTTP(S) 图片字节与内容类型（手动异步跟踪重定向 + 每跳固定已验 IP 防 DNS 重绑定 + 魔数校验）
async fn download_public_http_image_bytes(url_str: &str) -> Result<(Vec<u8>, String), String> {
    use futures_util::StreamExt;

    let trimmed = url_str.trim().to_string();
    let mut current_url =
        reqwest::Url::parse(&trimmed).map_err(|_| "无效的网络图片 URL".to_string())?;

    const MAX_REDIRECTS: usize = 5;
    const MAX_IMAGE_BYTES: usize = 15 * 1024 * 1024;
    let mut final_resp: Option<reqwest::Response> = None;

    for hop in 0..=MAX_REDIRECTS {
        let (host, safe_addrs) = resolve_verified_public_image_addrs(&current_url).await?;
        let mut builder = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(20))
            .redirect(reqwest::redirect::Policy::none());
        if host.parse::<std::net::IpAddr>().is_err() {
            builder = builder.resolve_to_addrs(&host, &safe_addrs);
        }
        let client = builder
            .build()
            .map_err(|e| format!("初始化下载客户端失败: {e}"))?;
        let resp = client
            .get(current_url.clone())
            .send()
            .await
            .map_err(|e| format!("下载网络图片失败: {e}"))?;

        if resp.status().is_redirection() {
            if hop >= MAX_REDIRECTS {
                return Err("网络图片重定向次数过多".to_string());
            }
            let Some(loc) = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
            else {
                return Err("网络图片重定向缺少目标地址".to_string());
            };
            current_url = current_url
                .join(loc.trim())
                .map_err(|_| "无效的网络图片重定向地址".to_string())?;
            continue;
        }
        final_resp = Some(resp);
        break;
    }

    let resp = final_resp.ok_or_else(|| "下载网络图片失败".to_string())?;
    if !resp.status().is_success() {
        return Err(format!("下载网络图片失败（HTTP {}）", resp.status().as_u16()));
    }
    if let Some(cl) = resp.content_length() {
        if cl > MAX_IMAGE_BYTES as u64 {
            return Err("图片大小超过 15 MB 限制".to_string());
        }
    }
    let header_mime = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|raw| raw.split(';').next())
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());
    if let Some(ref ct) = header_mime {
        let allowed_header = (ct.starts_with("image/") && !ct.contains("svg"))
            || ct == "application/octet-stream";
        if !allowed_header {
            return Err(format!("不支持的图片类型：{ct}"));
        }
    }

    // 流式分块读取并强制按 15 MB 截断保护，杜绝超大响应 OOM
    let mut raw_vec: Vec<u8> = Vec::new();
    let mut stream = resp.bytes_stream();
    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.map_err(|e| format!("读取网络图片字节失败: {e}"))?;
        if raw_vec.len().saturating_add(chunk.len()) > MAX_IMAGE_BYTES {
            return Err("图片大小超过 15 MB 限制".to_string());
        }
        raw_vec.extend_from_slice(&chunk);
    }
    if raw_vec.is_empty() {
        return Err("网络图片内容为空".to_string());
    }

    // 校验真实字节头魔数：缺 Content-Type 或 octet-stream 时由魔数定型；已声明 image/* 时阻止伪装文本/SVG 载荷
    let sniffed = sniff_bitmap_image_mime(&raw_vec);
    let content_type = match header_mime.as_deref() {
        None | Some("application/octet-stream") => sniffed
            .ok_or_else(|| "无法识别网络图片格式（已拒绝非位图内容）".to_string())?
            .to_string(),
        Some(ct) => {
            if let Some(real_mime) = sniffed {
                real_mime.to_string()
            } else {
                let prefix = String::from_utf8_lossy(&raw_vec[..raw_vec.len().min(64)])
                    .trim_start()
                    .to_lowercase();
                if prefix.starts_with('<') {
                    return Err("网络图片响应包含脚本或 XML 内容，已安全拦截".to_string());
                }
                ct.to_string()
            }
        }
    };
    Ok((raw_vec, content_type))
}

/// 异步将 Markdown 文档中的外部 HTTP(S) 图片流式下载并转存至本地（工作区进 `attachments/`，外部根进 `<文档名>.assets/`）
#[tauri::command]
async fn localize_external_image_cmd(
    url: String,
    root_id: Option<String>,
    doc_rel_path: Option<String>,
    state: State<'_, AppRuntime>,
) -> Result<StoredAttachmentMeta, String> {
    let (raw_vec, content_type) = download_public_http_image_bytes(&url).await?;
    let ext = match content_type.as_str() {
        "image/jpeg" | "image/jpg" => "jpg",
        "image/webp" => "webp",
        "image/gif" => "gif",
        "image/bmp" => "bmp",
        _ => "png",
    };
    let file_name = format!("web-image-{}.{ext}", chrono::Utc::now().timestamp_millis());
    let resolved = resolve_runtime_doc_root(&state, root_id.as_deref())?;
    let tracker = state.tracker.clone();
    if resolved.is_external() {
        let doc_rel = doc_rel_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "外部文档转存图片必须提供当前文档路径".to_string())?
            .to_string();
        let byte_len = raw_vec.len() as u64;
        return tauri::async_runtime::spawn_blocking(move || {
            let rel_path = save_external_doc_asset_bytes(
                &resolved,
                &doc_rel,
                &file_name,
                &raw_vec,
                &tracker,
            )?;
            let name = rel_path
                .rsplit('/')
                .next()
                .unwrap_or(&file_name)
                .to_string();
            Ok(StoredAttachmentMeta {
                id: name.clone(),
                name,
                rel_path,
                mime_type: content_type,
                size: byte_len,
            })
        })
        .await
        .map_err(|e| format!("保存外部文档图片失败: {e}"))?;
    }
    let dir = current_data_dir(&state);
    tauri::async_runtime::spawn_blocking(move || {
        save_attachment_bytes(&dir, &file_name, &content_type, &raw_vec)
    })
    .await
    .map_err(|e| format!("保存本地化图片失败: {e}"))?
}

/// 异步下载公开网络图片并直接交由系统原生离线 OCR 提取文字（绕过浏览器前端 CORS 限制）
#[tauri::command]
async fn ocr_external_image_url_cmd(url: String) -> Result<String, String> {
    let (bytes, _) = download_public_http_image_bytes(&url).await?;
    tauri::async_runtime::spawn_blocking(move || {
        let dyn_img = image::load_from_memory(&bytes)
            .map_err(|e| format!("解析网络图片格式失败: {e}"))?;
        let rgba = dyn_img.to_rgba8();
        let (w, h) = rgba.dimensions();
        let prepared = prepare_image_for_ocr(rgba.into_raw(), w, h)?;
        let res = run_ocr_on_prepared(&prepared, None)?;
        Ok(res.full_text)
    })
    .await
    .map_err(|e| format!("网络图片离线提字失败: {e}"))?
}

/// 异步对文档内任意图片二进制字节执行系统原生离线 OCR 文字提取（复用双端原生提字引擎）
#[tauri::command]
async fn ocr_image_bytes_cmd(
    request: tauri::ipc::Request<'_>,
) -> Result<String, String> {
    const MAX_OCR_IMAGE_BYTES: usize = 25 * 1024 * 1024;
    let bytes = extract_raw_ipc_bytes(&request)?;
    if bytes.is_empty() {
        return Err("图片数据为空".to_string());
    }
    if bytes.len() > MAX_OCR_IMAGE_BYTES {
        return Err("图片体积过大（超过 25 MB 上限），无法执行离线提字".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let dyn_img = image::load_from_memory(&bytes)
            .map_err(|e| format!("解析图片格式失败: {e}"))?;
        let rgba = dyn_img.to_rgba8();
        let (w, h) = rgba.dimensions();
        let prepared = prepare_image_for_ocr(rgba.into_raw(), w, h)?;
        let res = run_ocr_on_prepared(&prepared, None)?;
        Ok(res.full_text)
    })
    .await
    .map_err(|e| format!("图片离线提字失败: {e}"))?
}

#[tauri::command]
fn reveal_doc_entry_cmd(
    app: AppHandle,
    rel_path: String,
    root_id: Option<String>,
    state: State<'_, AppRuntime>,
) -> Result<(), String> {
    let full = if rel_path.trim().is_empty() {
        let resolved = resolve_runtime_doc_root(&state, root_id.as_deref())?;
        match resolved {
            ResolvedDocRoot::Workspace { docs_root, .. } => docs_root,
            ResolvedDocRoot::ExternalFolder { root_dir, .. } => root_dir,
            ResolvedDocRoot::ExternalFile { file_path, .. } => file_path,
        }
    } else {
        let resolved = resolve_runtime_doc_root(&state, root_id.as_deref())?;
        resolve_doc_path_in_root(&resolved, &rel_path)?.1
    };
    if !full.exists() {
        return Err("文件或文件夹不存在".to_string());
    }
    app.opener()
        .reveal_item_in_dir(full.to_string_lossy().as_ref())
        .map_err(|e| format!("无法在系统中定位文件: {e}"))
}

/// 异步检索知识库增量内存搜索索引并返回相关性排序结果（支持工作区与已挂载外部根）
#[tauri::command]
async fn search_docs_cmd(
    app: AppHandle,
    query: String,
    root_id: Option<String>,
) -> Result<Vec<DocSearchHit>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntime>();
        let resolved = resolve_runtime_doc_root(&state, root_id.as_deref())?;
        search_docs_in_root(&resolved, &query, 20)
    })
    .await
    .map_err(|e| format!("Failed to search docs: {e}"))?
}

/// 异步汇总自有工作区与全部在线外部根的文档引用图谱（供知识星球使用，离线根跳过）
#[tauri::command]
async fn get_knowledge_graph_cmd(app: AppHandle) -> Result<KnowledgeGraphPayload, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntime>();
        let (data_dir, roots) = {
            let cfg = state.config.lock().unwrap();
            (cfg.active_data_dir(), cfg.doc_roots.clone())
        };
        build_knowledge_graph(&data_dir, &roots)
    })
    .await
    .map_err(|e| format!("构建知识星球图谱失败: {e}"))?
}

// ================= ATTACHMENT COMMANDS =================

#[tauri::command]
async fn pick_attachment_files_cmd(app: AppHandle, images_only: bool) -> Vec<String> {
    tauri::async_runtime::spawn_blocking(move || {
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
    })
    .await
    .unwrap_or_default()
}

/// 异步导入本地文件到当前工作区附件目录
#[tauri::command]
async fn import_attachment_file_cmd(
    app: AppHandle,
    source_path: String,
) -> Result<StoredAttachmentMeta, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntime>();
        let dir = current_data_dir(&state);
        let expanded_src = doc_roots::expand_user_tilde_path(&source_path)?;
        import_attachment_file(&dir, &expanded_src)
    })
    .await
    .map_err(|e| format!("Failed to import attachment file: {e}"))?
}

/// 通过原生二进制 IPC 保存附件原始字节流（消除 `Array.from(Uint8Array)` JSON 膨胀并异步卸载写盘）
#[tauri::command]
async fn save_attachment_bytes_cmd(
    request: tauri::ipc::Request<'_>,
    state: State<'_, AppRuntime>,
) -> Result<StoredAttachmentMeta, String> {
    let bytes = extract_raw_ipc_bytes(&request)?;
    if bytes.is_empty() {
        return Err("附件内容为空".to_string());
    }
    let file_name = extract_decoded_header(&request, "x-file-name")?;
    let mime_type = extract_decoded_header(&request, "x-mime-type")?;
    let dir = current_data_dir(&state);
    tauri::async_runtime::spawn_blocking(move || {
        save_attachment_bytes(&dir, &file_name, &mime_type, &bytes)
    })
    .await
    .map_err(|e| format!("Failed to save attachment bytes: {e}"))?
}

/// 异步读取工作区附件并编码为 Data URL 返回前端渲染预览
#[tauri::command]
async fn read_attachment_data_url_cmd(
    app: AppHandle,
    rel_path: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntime>();
        let dir = current_data_dir(&state);
        read_attachment_data_url(&dir, &rel_path)
    })
    .await
    .map_err(|e| format!("Failed to read attachment data url: {e}"))?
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

/// 异步删除未再被知识库引用的附件物理文件（持统一写锁校验，避免阻塞异步工作池与写盘竞态）
#[tauri::command]
async fn delete_attachment_file_cmd(app: AppHandle, rel_path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntime>();
        let dir = current_data_dir(&state);
        let _guard = state.shard_lock.lock().unwrap();
        delete_attachment_file(&dir, &rel_path)
    })
    .await
    .map_err(|e| format!("Failed to delete attachment file: {e}"))?
}

/// 异步扫描并清理工作区中未被任何任务、灵感或知识库引用的孤立附件
#[tauri::command]
async fn cleanup_orphan_attachments_cmd(app: AppHandle) -> Result<OrphanCleanupResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntime>();
        let dir = current_data_dir(&state);
        cleanup_orphan_attachments(&dir)
    })
    .await
    .map_err(|e| format!("Failed to cleanup orphan attachments: {e}"))?
}

/// 异步检测并导入用户粘贴的本地文件路径至工作区附件目录
#[tauri::command]
async fn try_import_local_path_cmd(
    app: AppHandle,
    raw_path: String,
) -> Result<Option<StoredAttachmentMeta>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntime>();
        let dir = current_data_dir(&state);
        try_import_local_path(&dir, &raw_path)
    })
    .await
    .map_err(|e| format!("Failed to import local path: {e}"))?
}

// ================= GIT SYNC COMMANDS =================

/// 按需异步获取当前工作区 Git 状态（`include_commits = Some(false)` 时跳过 `git log`）
#[tauri::command]
async fn git_status_cmd(
    app: AppHandle,
    include_commits: Option<bool>,
) -> Result<GitStatus, String> {
    let include = include_commits.unwrap_or(true);
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntime>();
        let dir = current_data_dir(&state);
        get_git_status_with_options(&dir, include)
    })
    .await
    .map_err(|e| format!("Failed to read git status: {e}"))
}

#[tauri::command]
async fn git_test_connection_cmd(
    remote_url: String,
    auth: GitAuth,
) -> Result<GitConnectionResult, String> {
    tauri::async_runtime::spawn_blocking(move || git_test_connection(&remote_url, &auth))
        .await
        .map_err(|e| format!("Failed to test git connection: {e}"))
}

/// 异步初始化当前工作区为 Git 仓库并绑定远端地址与分支
#[tauri::command]
async fn git_init_bind_cmd(
    app: AppHandle,
    remote_url: String,
    branch: String,
) -> Result<GitStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntime>();
        ensure_git_mode(&state)?;
        let dir = current_data_dir(&state);
        let st = git_init_bind(&dir, &remote_url, &branch)?;
        {
            let mut cfg = state.config.lock().unwrap();
            cfg.git_remote_url = remote_url.trim().to_string();
            if !st.is_detached && is_valid_git_branch_name(&st.branch) {
                cfg.git_branch = st.branch.clone();
            } else if is_valid_git_branch_name(&branch) {
                cfg.git_branch = branch.trim().to_string();
            }
            let _ = save_app_config(&state.config_path, &cfg);
        }
        Ok(st)
    })
    .await
    .map_err(|e| format!("Failed to bind git remote: {e}"))?
}

#[tauri::command]
async fn git_clone_into_dir_cmd(
    app: AppHandle,
    remote_url: String,
    target_dir: String,
    branch: String,
    auth: GitAuth,
) -> Result<WorkspaceBundle, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntime>();
        let watcher_state = app.state::<WatcherState>();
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
            if !st.is_detached && is_valid_git_branch_name(&st.branch) {
                cfg.git_branch = st.branch;
            } else if is_valid_git_branch_name(&branch) {
                cfg.git_branch = branch.trim().to_string();
            }
            cfg.git_auth_mode = auth.mode;
            cfg.git_username = auth.username;
            cfg.git_token = auth.token;
            let pruned = prune_overlapping_roots_for_data_dirs(&mut cfg);
            save_app_config(&state.config_path, &cfg)?;
            for removed in &pruned {
                cleanup_removed_external_root(&app, removed);
            }
        }
        sync_external_watcher_from_config(&app, &state);
        if let Ok(mut w_guard) = watcher_state.0.lock() {
            *w_guard = start_watcher(app.clone(), target.clone(), state.tracker.clone()).ok();
        }
        close_all_sticky_windows(&app, Some(&prev_dir), Some(&state.tracker));
        if let Some(mobile) = app.try_state::<MobileServerState>() {
            mobile.broadcast_external_change("workspace-switched");
        }
        load_workspace(&target)
    })
    .await
    .map_err(|e| format!("Failed to clone git repo: {e}"))?
}

/// 异步拉取远端 Git 更新并按需执行 JSON 语义合并，通知前后端刷新文档与工作区
#[tauri::command]
async fn git_pull_prepare_cmd(app: AppHandle) -> Result<GitPullResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntime>();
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
    })
    .await
    .map_err(|e| format!("Failed to pull git remote: {e}"))?
}

#[tauri::command]
async fn git_commit_and_push_cmd(
    app: AppHandle,
    message: Option<String>,
) -> Result<GitPushResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntime>();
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
    })
    .await
    .map_err(|e| format!("Failed to commit and push git repo: {e}"))?
}

pub fn create_and_open_sticky_from_tray(app: &AppHandle) {
    // Offload off the main/event-loop thread so Windows WebView2 never deadlocks on
    // `WebviewWindowBuilder::build()` when invoked from tray menus or global shortcuts.
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        match open_new_draft_sticky_window(&app_handle, Some("yellow"), None) {
            Ok(id) => {
                hotkey_diag::log_event("ACTION_STICKY_OK", &format!("id={id}")); // [DEBUG-hk91]
            }
            Err(err) => {
                hotkey_diag::log_event("ACTION_STICKY_ERR", &err); // [DEBUG-hk91]
                eprintln!("[Anchor] Failed to create sticky window from tray/shortcut: {err}");
            }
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

// ================= LOCAL MCP AGENT HUB COMMANDS =================

/// 获取本地智能体协议（MCP）服务运行态、端口、令牌、删除保护设置与近期操作流水
#[tauri::command]
fn get_mcp_server_status_cmd(mcp: State<'_, McpServerState>) -> McpServerStatus {
    mcp.get_status()
}

/// 更新本地智能体协议（MCP）启停状态、监听端口与删除二次确认开关，并持久化本机配置
#[tauri::command]
fn update_mcp_settings_cmd(
    enabled: bool,
    port: u16,
    confirm_delete: bool,
    state: State<'_, AppRuntime>,
    mcp: State<'_, McpServerState>,
) -> Result<McpServerStatus, String> {
    let target_port = normalize_mcp_port(port);
    let status = mcp.apply_settings(enabled, target_port, confirm_delete)?;
    let token_now = mcp.current_token();
    {
        let mut cfg = state.config.lock().unwrap();
        cfg.mcp_enabled = status.enabled;
        cfg.mcp_port = status.port;
        cfg.mcp_token = token_now;
        cfg.mcp_confirm_delete = status.confirm_delete;
        save_app_config(&state.config_path, &cfg)?;
    }
    Ok(status)
}

/// 重新轮换本地智能体协议私有鉴权令牌并写入本机 0600 配置
#[tauri::command]
fn rotate_mcp_token_cmd(
    state: State<'_, AppRuntime>,
    mcp: State<'_, McpServerState>,
) -> Result<McpServerStatus, String> {
    let status = mcp.rotate_token();
    {
        let mut cfg = state.config.lock().unwrap();
        cfg.mcp_token = status.token.clone();
        save_app_config(&state.config_path, &cfg)?;
    }
    Ok(status)
}

/// 清空本机缓存中的近期智能体操作审计流水
#[tauri::command]
fn clear_mcp_audit_logs_cmd(mcp: State<'_, McpServerState>) -> McpServerStatus {
    mcp.clear_audit_logs()
}

/// 生成主窗口首帧初始化脚本，在 HTML/CSS 解析前注入材质模式（native / solid）
fn main_window_vibrancy_script(mode: &str) -> String {
    format!(
        "(function(){{window.__ANCHOR_VIBRANCY__='{mode}';var r=document.documentElement;if(r){{r.dataset.vibrancy='{mode}';}}}})();"
    )
}

/// 通过 ntdll::RtlGetVersion 读取真实 Windows Build 号，识别 Windows 11（Build >= 22000）以决定是否启用 Mica 原生材质
#[cfg(target_os = "windows")]
fn is_windows_11_or_later() -> bool {
    #[repr(C)]
    struct RtlOsVersionInfoW {
        dw_os_version_info_size: u32,
        dw_major_version: u32,
        dw_minor_version: u32,
        dw_build_number: u32,
        dw_platform_id: u32,
        sz_csd_version: [u16; 128],
    }

    #[link(name = "ntdll")]
    extern "system" {
        fn RtlGetVersion(lp_version_information: *mut RtlOsVersionInfoW) -> i32;
    }

    let mut info = RtlOsVersionInfoW {
        dw_os_version_info_size: std::mem::size_of::<RtlOsVersionInfoW>() as u32,
        dw_major_version: 0,
        dw_minor_version: 0,
        dw_build_number: 0,
        dw_platform_id: 0,
        sz_csd_version: [0; 128],
    };
    let status = unsafe { RtlGetVersion(&mut info) };
    status == 0 && info.dw_build_number >= 22000
}

/// 按全局诗境主题与外观模式计算桌面主窗原生毛玻璃的明暗基座（防止暗色系统壁纸染灰浅色暖宣纸侧栏）
fn resolve_native_window_theme(ui_skin: &str, theme: &str) -> Option<Theme> {
    let skin = normalize_ui_skin(ui_skin);
    if skin == "frost-night" {
        return Some(Theme::Dark);
    }
    if skin != "nautical" {
        return Some(Theme::Light);
    }
    match theme {
        "dark" => Some(Theme::Dark),
        "light" => Some(Theme::Light),
        _ => None,
    }
}

/// 按当前操作系统能力动态创建主窗口并挂载原生液态玻璃材质（macOS Sidebar / Win11 Mica / Win10 实色）
fn create_main_window(app: &AppHandle, ui_skin: &str, theme: &str) -> tauri::Result<()> {
    let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("Anchor")
        .theme(resolve_native_window_theme(ui_skin, theme))
        .inner_size(1460.0, 900.0)
        .min_inner_size(1420.0, 780.0)
        .center();

    #[cfg(target_os = "macos")]
    let builder = builder
        .transparent(true)
        .title_bar_style(TitleBarStyle::Overlay)
        .hidden_title(true)
        .effects(
            EffectsBuilder::new()
                .effect(Effect::Sidebar)
                .state(EffectState::FollowsWindowActiveState)
                .build(),
        )
        .initialization_script(&main_window_vibrancy_script("native"));

    #[cfg(target_os = "windows")]
    let builder = if is_windows_11_or_later() {
        builder
            .transparent(true)
            .decorations(true)
            .effects(EffectsBuilder::new().effect(Effect::Mica).build())
            .initialization_script(&main_window_vibrancy_script("native"))
    } else {
        builder
            .transparent(false)
            .decorations(true)
            .initialization_script(&main_window_vibrancy_script("solid"))
    };

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let builder = builder
        .transparent(false)
        .decorations(true)
        .initialization_script(&main_window_vibrancy_script("solid"));

    builder.build()?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();

    // Windows 单实例插件必须最先注册，接收二次启动通过文件关联 / 拖放传来的命令行路径
    #[cfg(target_os = "windows")]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
        let paths = extract_openable_cli_paths(argv);
        if paths.is_empty() {
            tray::show_main_window(app);
        } else {
            process_incoming_open_paths(app, paths);
        }
    }));

    let builder = builder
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
        .on_menu_event(|app, event| {
            let _ = handle_pin_context_menu_event(app, event.id.as_ref());
        })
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
            let initial_doc_roots = config.doc_roots.clone();
            let initial_ui_skin = config.ui_skin.clone();
            let initial_theme = config.theme.clone();
            let initial_mcp_cfg = config.clone();
            let runtime = AppRuntime {
                config_path,
                config: Mutex::new(config),
                tracker: tracker.clone(),
                shard_lock: shard_lock.clone(),
            };
            app.manage(runtime);
            let pending_open_state = PendingOpenPathsState::default();
            #[cfg(target_os = "windows")]
            {
                let boot_paths = extract_openable_cli_paths(std::env::args());
                if !boot_paths.is_empty() {
                    pending_open_state.enqueue(boot_paths);
                }
            }
            app.manage(pending_open_state);
            app.manage(Arc::new(ExitFlushCoordinator::new()));
            app.manage(StickyState::new(&config_dir, shard_lock.clone()));

            // Initialize Mobile Companion HTTP server state (off by default)
            let app_for_dir = app.handle().clone();
            let app_for_prefs = app.handle().clone();
            let app_for_assets = app.handle().clone();
            let dev_asset_fallback = default_dist_asset_loader();
            let app_for_shard = app.handle().clone();
            let app_for_docs = app.handle().clone();
            let app_for_docs_links = app.handle().clone();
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
                        ui_accent: cfg.ui_accent.clone(),
                        ui_skin: cfg.ui_skin.clone(),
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
                Arc::new(move |rewritten_paths: Vec<String>| {
                    if !rewritten_paths.is_empty() {
                        let _ = app_for_docs_links.emit("docs:links-rewritten", &rewritten_paths);
                    }
                }),
                Arc::new(move |st| {
                    update_tray_mobile_status(&app_for_status, st.running);
                    let _ = app_for_status.emit_to("main", "mobile://status-changed", st);
                }),
                base_cache_dir.join("mobile-thumbs"),
            );
            app.manage(mobile_state);

            // 初始化本地智能体协议（MCP）中枢（仅当桌面端在线且开启开关时监听 127.0.0.1）
            let app_mcp_cfg_read = app.handle().clone();
            let app_mcp_cfg_mut = app.handle().clone();
            let app_mcp_shard = app.handle().clone();
            let app_mcp_docs = app.handle().clone();
            let app_mcp_links = app.handle().clone();
            let app_mcp_root_rem = app.handle().clone();
            let app_mcp_sticky = app.handle().clone();
            let app_mcp_status = app.handle().clone();
            let mcp_shard_lock = app.state::<AppRuntime>().shard_lock.clone();
            let mcp_state = McpServerState::new(
                &initial_mcp_cfg,
                McpHostHooks {
                    config_provider: Arc::new(move || {
                        let rt = app_mcp_cfg_read.state::<AppRuntime>();
                        let snap = rt.config.lock().unwrap().clone();
                        snap
                    }),
                    mutate_config: Arc::new(move |mutator| {
                        let rt = app_mcp_cfg_mut.state::<AppRuntime>();
                        let mut cfg = rt.config.lock().unwrap();
                        mutator(&mut cfg);
                        save_app_config(&rt.config_path, &cfg)
                    }),
                    tracker: tracker.clone(),
                    shard_lock: mcp_shard_lock,
                    cache_dir: base_cache_dir.clone(),
                    on_shard_update: Arc::new(move |evt| {
                        let shard_name = evt.shard.clone();
                        let _ = app_mcp_shard.emit_to("main", "workspace://mobile-shard-updated", evt);
                        if let Some(mobile) = app_mcp_shard.try_state::<MobileServerState>() {
                            if mobile.is_running() {
                                mobile.broadcast_external_change(&shard_name);
                            }
                        }
                    }),
                    on_docs_update: Arc::new(move |root_id_opt| {
                        if let Some(ext_id) = root_id_opt {
                            let _ = app_mcp_docs.emit("docs://external-root-change", ext_id);
                        } else {
                            let _ = app_mcp_docs.emit_to("main", "workspace://docs-external-change", ());
                            if let Some(mobile) = app_mcp_docs.try_state::<MobileServerState>() {
                                if mobile.is_running() {
                                    mobile.broadcast_external_change("docs");
                                }
                            }
                        }
                    }),
                    on_docs_links_rewritten: Arc::new(move |rewritten_paths: Vec<String>| {
                        if !rewritten_paths.is_empty() {
                            let _ = app_mcp_links.emit("docs:links-rewritten", &rewritten_paths);
                        }
                    }),
                    on_external_root_removed: Arc::new(move |removed_root| {
                        let rt = app_mcp_root_rem.state::<AppRuntime>();
                        cleanup_removed_external_root(&app_mcp_root_rem, &removed_root);
                        sync_external_watcher_from_config(&app_mcp_root_rem, &rt);
                    }),
                    on_external_watcher_sync: Arc::new({
                        let app_sync = app.handle().clone();
                        move || {
                            let rt = app_sync.state::<AppRuntime>();
                            sync_external_watcher_from_config(&app_sync, &rt);
                        }
                    }),
                    on_sticky_changed: Arc::new(move |val, open_opt| {
                        let sticky_id = val
                            .get("id")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string());
                        let deleted = val.get("deletedAt").is_some_and(|v| !v.is_null());
                        if val.get("content").is_some() || deleted {
                            let _ = app_mcp_sticky.emit("workspace://stickies-changed", val.clone());
                        }
                        if let Some(sid) = sticky_id {
                            let rt = app_mcp_sticky.state::<AppRuntime>();
                            let dir = current_data_dir(&rt);
                            let trk = rt.tracker.clone();
                            if deleted || open_opt == Some(false) {
                                let app_c = app_mcp_sticky.clone();
                                let sid_c = sid.clone();
                                tauri::async_runtime::spawn_blocking(move || {
                                    let _ = close_sticky_window(&app_c, &sid_c, Some(&dir), Some(&trk));
                                    if deleted {
                                        if let Some(st) = app_c.try_state::<StickyState>() {
                                            st.remove_bounds(&sid_c);
                                        }
                                    }
                                });
                            } else if open_opt == Some(true) {
                                let pinned = val
                                    .get("pinned")
                                    .and_then(|v| v.as_bool())
                                    .unwrap_or(true);
                                let app_c = app_mcp_sticky.clone();
                                let sid_c = sid.clone();
                                tauri::async_runtime::spawn_blocking(move || {
                                    let _ = open_sticky_window(&app_c, &sid_c, pinned, None, true);
                                });
                            } else if let Some(pinned) = val.get("pinned").and_then(|v| v.as_bool()) {
                                let _ = apply_sticky_pinned(&app_mcp_sticky, &sid, pinned);
                            }
                        }
                    }),
                    on_status_change: Arc::new(move |st| {
                        let _ = app_mcp_status.emit_to("main", "mcp://status-changed", st);
                    }),
                },
            );
            // 若首次启动生成了新私有令牌，写回本机 config.json 保持重启稳定
            if initial_mcp_cfg.mcp_token.trim().is_empty() {
                let generated = mcp_state.current_token();
                let rt = app.state::<AppRuntime>();
                let mut cfg = rt.config.lock().unwrap();
                cfg.mcp_token = generated;
                let _ = save_app_config(&rt.config_path, &cfg);
            }
            if initial_mcp_cfg.mcp_enabled {
                let _ = mcp_state.apply_settings(
                    true,
                    initial_mcp_cfg.mcp_port,
                    initial_mcp_cfg.mcp_confirm_delete,
                );
            }
            app.manage(mcp_state);

            // 所有全局 Runtime 状态注册就绪后再按平台能力动态创建主窗口并挂载原生材质与匹配极性
            create_main_window(app.handle(), &initial_ui_skin, &initial_theme)?;

            if let Ok(tray_state) = setup_tray(app.handle()) {
                app.manage(tray_state);
            }

            // [DEBUG-hk91] 初始化轻量快捷键诊断日志并安装 macOS 系统生命周期观察者
            hotkey_diag::init(&base_cache_dir, &initial_shortcuts);
            hotkey_diag::install_macos_observers(app.handle().clone());

            // 启动后延迟 1.5s 按配置开关条件预热隐藏浮窗（未开启功能不占用 WebView 内存），
            // 同步启动剪贴板后台监听并注册 4 组全局快捷键
            schedule_conditional_prewarm(app.handle().clone());
            start_clipboard_background_tasks(app.handle().clone(), clipboard_runtime);
            if let Err(err) = sync_all_global_shortcuts(
                app.handle(),
                &GlobalShortcutsSpec::default(),
                &initial_shortcuts,
            ) {
                hotkey_diag::log_event("BOOT_SHORTCUT_WARN", &err); // [DEBUG-hk91]
                eprintln!("[Anchor] Global shortcut registration warning: {err}");
            }

            // Prune leftover empty stickies & auto-open ONLY non-empty stickies marked `autoOpen: true`
            // BEFORE starting the background FSEvents file watcher so startup disk reads don't race TCC.
            open_auto_open_stickies(app.handle(), &data_dir, &tracker);

            let active_watcher =
                start_watcher(app.handle().clone(), data_dir.clone(), tracker.clone()).ok();
            app.manage(WatcherState(Arc::new(Mutex::new(active_watcher))));
            let ext_watcher = ExternalRootsWatcher::start(
                app.handle().clone(),
                &initial_doc_roots,
                tracker.clone(),
            )
            .ok();
            app.manage(ExternalWatcherState(Arc::new(Mutex::new(ext_watcher))));

            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::Destroyed => {
                notify_window_destroyed(window.label());
            }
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
                    hotkey_diag::log_event("WINDOW_MAIN", "hide_to_tray"); // [DEBUG-hk91]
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
            flush_all_windows_cmd,
            export_json_backup_cmd,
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
            read_clipboard_item_text_cmd,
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
            show_pin_context_menu_cmd,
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
            list_doc_roots_cmd,
            pick_doc_root_cmd,
            unmount_doc_root_cmd,
            mount_doc_root_parent_cmd,
            take_pending_open_paths_cmd,
            open_doc_paths_cmd,
            read_doc_asset_cmd,
            save_doc_asset_bytes_cmd,
            import_doc_asset_path_cmd,
            list_docs_tree_cmd,
            read_doc_file_cmd,
            read_doc_pdf_bytes_cmd,
            write_doc_file_cmd,
            create_doc_folder_cmd,
            rename_doc_entry_cmd,
            delete_doc_entry_cmd,
            import_md_files_cmd,
            import_md_folder_cmd,
            import_doc_paths_cmd,
            export_doc_file_cmd,
            export_doc_pdf_cmd,
            export_doc_html_cmd,
            export_doc_png_cmd,
            list_doc_history_cmd,
            read_doc_history_cmd,
            localize_external_image_cmd,
            ocr_external_image_url_cmd,
            ocr_image_bytes_cmd,
            reveal_doc_entry_cmd,
            search_docs_cmd,
            get_knowledge_graph_cmd,
            get_mobile_server_status_cmd,
            start_mobile_server_cmd,
            stop_mobile_server_cmd,
            retry_mobile_tunnel_cmd,
            update_mobile_auto_stop_cmd,
            refresh_mobile_pairing_cmd,
            revoke_mobile_session_cmd,
            get_mcp_server_status_cmd,
            update_mcp_settings_cmd,
            rotate_mcp_token_cmd,
            clear_mcp_audit_logs_cmd,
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
                    hotkey_diag::log_event("APP_LIFECYCLE", "exit"); // [DEBUG-hk91]
                    if let Some(sticky) = app_handle.try_state::<StickyState>() {
                        sticky.flush_bounds_now();
                    }
                    if let Some(mcp) = app_handle.try_state::<McpServerState>() {
                        let _ = mcp.stop();
                    }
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
                    hotkey_diag::log_event("APP_LIFECYCLE", "reopen"); // [DEBUG-hk91]
                    tray::show_main_window(app_handle);
                }
                #[cfg(target_os = "macos")]
                tauri::RunEvent::Opened { urls } => {
                    let paths: Vec<PathBuf> = urls
                        .into_iter()
                        .filter_map(|u| u.to_file_path().ok())
                        .collect();
                    if !paths.is_empty() {
                        process_incoming_open_paths(app_handle, paths);
                    }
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
