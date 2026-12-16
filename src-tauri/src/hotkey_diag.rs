//! 临时诊断模块（[DEBUG-hk91]）：用于定位 macOS 长时驻留后全局快捷键失效的精确故障层。
//! 复现并定位根因后，检索 `[DEBUG-hk91]` 即可整块安全清理。

use crate::clipboard_monitor::CLIPBOARD_WINDOW_LABEL;
use crate::permissions;
use crate::quick_capture::{GlobalShortcutsSpec, QUICK_CAPTURE_LABEL};
use crate::screenshot::SCREENSHOT_OVERLAY_LABEL;
use chrono::Local;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

/// 日志统一前缀标识，便于日志检索与收尾清理
pub const DIAG_TAG: &str = "[DEBUG-hk91]";

/// 单个诊断日志文件体积上限（2 MB），超限后自动轮转覆盖 `.1` 备份
const MAX_DIAG_LOG_BYTES: u64 = 2 * 1024 * 1024;

struct DiagState {
    last_hotkey: Option<(String, Instant)>,
    last_os_event: Option<(String, Instant)>,
}

struct DiagRuntime {
    log_path: PathBuf,
    started_at: Instant,
    state: Mutex<DiagState>,
}

static DIAG_RUNTIME: OnceLock<DiagRuntime> = OnceLock::new();

/// 初始化快捷键诊断日志运行态并写入启动基线记录
pub fn init(cache_dir: &Path, initial_spec: &GlobalShortcutsSpec) {
    let _ = fs::create_dir_all(cache_dir);
    let log_path = cache_dir.join("hotkey-diag.log");
    let _ = DIAG_RUNTIME.set(DiagRuntime {
        log_path: log_path.clone(),
        started_at: Instant::now(),
        state: Mutex::new(DiagState {
            last_hotkey: None,
            last_os_event: None,
        }),
    });

    log_event(
        "BOOT",
        &format!(
            "log_path={} spec=[{}] secure_input={} tcc=(screen={},ax={})",
            log_path.display(),
            format_spec(initial_spec),
            secure_event_input_label(),
            permissions::check_screen_recording_permission(),
            permissions::check_accessibility_permission(),
        ),
    );
}

/// 将四组全局快捷键配置格式化为无敏感信息的摘要字符串
pub fn format_spec(spec: &GlobalShortcutsSpec) -> String {
    format!(
        "qc={}({}) sticky={}({}) cb={}({}) ss={}({})",
        spec.quick_capture.0.trim(),
        spec.quick_capture.1,
        spec.sticky.0.trim(),
        spec.sticky.1,
        spec.clipboard.0.trim(),
        spec.clipboard.1,
        spec.screenshot.0.trim(),
        spec.screenshot.1,
    )
}

/// 写入一条带统一前缀、本地时间戳、进程号与运行时长的诊断日志（安全容忍 stderr 断管，绝不跨 FFI 恐慌）
pub fn log_event(category: &str, detail: &str) {
    let Some(rt) = DIAG_RUNTIME.get() else {
        return;
    };
    let ts = Local::now().format("%Y-%m-%d %H:%M:%S%.3f");
    let pid = std::process::id();
    let up_secs = rt.started_at.elapsed().as_secs();
    let line = format!("{DIAG_TAG} {ts} pid={pid} up={up_secs}s {category} {detail}");

    // 显式忽略 stderr 写入错误，防止终端管道关闭（EPIPE）在 extern "C" 热键回调中触发 panic 中止进程
    let _ = writeln!(std::io::stderr(), "{line}");

    let _guard = rt.state.lock().unwrap_or_else(|e| e.into_inner());
    rotate_if_oversized(&rt.log_path);
    if let Ok(mut file) = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&rt.log_path)
    {
        let _ = writeln!(file, "{line}");
    }
}

/// 当诊断日志文件超过体积上限时执行单份备份轮转，防止长时间挂机占满磁盘
fn rotate_if_oversized(path: &Path) {
    let Ok(meta) = fs::metadata(path) else {
        return;
    };
    if meta.len() < MAX_DIAG_LOG_BYTES {
        return;
    }
    let backup = path.with_extension("log.1");
    let _ = fs::remove_file(&backup);
    let _ = fs::rename(path, &backup);
}

/// 记录全局快捷键底层回调命中（用于区分是系统未投递还是窗口层执行异常）
pub fn record_hotkey_callback(name: &str, combo: &str, state_label: &str) {
    if let Some(rt) = DIAG_RUNTIME.get() {
        let mut guard = rt.state.lock().unwrap_or_else(|e| e.into_inner());
        guard.last_hotkey = Some((format!("{name}:{combo}:{state_label}"), Instant::now()));
    }
    log_event(
        "HOTKEY_CALLBACK",
        &format!(
            "name={name} combo={combo} state={state_label} secure_input={}",
            secure_event_input_label()
        ),
    );
}

/// 记录 macOS 系统生命周期事件（睡眠、唤醒、锁屏、解锁、屏幕与输入源变更）
#[cfg(target_os = "macos")]
fn record_os_notification(notif_name: &str) {
    if let Some(rt) = DIAG_RUNTIME.get() {
        let mut guard = rt.state.lock().unwrap_or_else(|e| e.into_inner());
        guard.last_os_event = Some((notif_name.to_string(), Instant::now()));
    }
    log_event(
        "OS_LIFECYCLE",
        &format!(
            "notification={notif_name} secure_input={}",
            secure_event_input_label()
        ),
    );
}

/// 查询指定窗口在当前运行态的可见性与面板归属状态（macOS 优先区分 NSPanel 与普通 NSWindow）
fn inspect_window_state(app: &AppHandle, label: &str) -> String {
    #[cfg(target_os = "macos")]
    {
        use objc2::MainThreadMarker;
        use tauri_nspanel::ManagerExt;
        if MainThreadMarker::new().is_some() {
            if let Ok(panel) = app.get_webview_panel(label) {
                if panel.is_visible() {
                    return "panel:vis".to_string();
                }
                return "panel:hid".to_string();
            }
        }
    }
    match app.get_webview_window(label) {
        Some(win) => {
            if win.is_visible().unwrap_or(false) {
                "win:vis".to_string()
            } else {
                "win:hid".to_string()
            }
        }
        None => "none".to_string(),
    }
}

/// 在用户点击菜单栏托盘时采集只读健康快照（不触发任何重注册或窗口改动，避免掩盖现场）
pub fn log_tray_snapshot(app: &AppHandle, trigger: &str, spec_opt: Option<&GlobalShortcutsSpec>) {
    let (last_hk_summary, last_os_summary) = if let Some(rt) = DIAG_RUNTIME.get() {
        let guard = rt.state.lock().unwrap_or_else(|e| e.into_inner());
        let hk = match &guard.last_hotkey {
            Some((label, at)) => format!("{label}({}s_ago)", at.elapsed().as_secs()),
            None => "none".to_string(),
        };
        let os = match &guard.last_os_event {
            Some((label, at)) => format!("{label}({}s_ago)", at.elapsed().as_secs()),
            None => "none".to_string(),
        };
        (hk, os)
    } else {
        ("uninit".to_string(), "uninit".to_string())
    };

    let reg_summary = match spec_opt {
        Some(spec) => {
            let check_reg = |combo: &str, enabled: bool| -> String {
                if !enabled {
                    return "off".to_string();
                }
                let trimmed = combo.trim();
                if trimmed.is_empty() {
                    return "empty".to_string();
                }
                match trimmed.parse::<Shortcut>() {
                    Ok(sc) => {
                        if app.global_shortcut().is_registered(sc) {
                            "reg".to_string()
                        } else {
                            "MISSING".to_string()
                        }
                    }
                    Err(_) => "invalid".to_string(),
                }
            };
            format!(
                "qc={} sticky={} cb={} ss={}",
                check_reg(&spec.quick_capture.0, spec.quick_capture.1),
                check_reg(&spec.sticky.0, spec.sticky.1),
                check_reg(&spec.clipboard.0, spec.clipboard.1),
                check_reg(&spec.screenshot.0, spec.screenshot.1),
            )
        }
        None => "config_busy".to_string(),
    };

    log_event(
        "TRAY_SNAPSHOT",
        &format!(
            "trigger={trigger} secure_input={} plugin_reg=[{reg_summary}] last_hk={last_hk_summary} last_os={last_os_summary} tcc=(screen={},ax={}) wins=(main={},qc={},cb={},ss={})",
            secure_event_input_label(),
            permissions::check_screen_recording_permission(),
            permissions::check_accessibility_permission(),
            inspect_window_state(app, "main"),
            inspect_window_state(app, QUICK_CAPTURE_LABEL),
            inspect_window_state(app, CLIPBOARD_WINDOW_LABEL),
            inspect_window_state(app, SCREENSHOT_OVERLAY_LABEL),
        ),
    );
}

/// 在主线程安全查询 macOS 是否处于安全输入状态（避免在非主线程调用 Carbon HIToolbox）
#[cfg(target_os = "macos")]
fn secure_event_input_label() -> &'static str {
    use objc2::MainThreadMarker;
    if MainThreadMarker::new().is_none() {
        return "non_main";
    }
    #[link(name = "Carbon", kind = "framework")]
    extern "C" {
        fn IsSecureEventInputEnabled() -> u8;
    }
    if unsafe { IsSecureEventInputEnabled() != 0 } {
        "true"
    } else {
        "false"
    }
}

/// 非 macOS 平台的安全输入状态占位实现
#[cfg(not(target_os = "macos"))]
fn secure_event_input_label() -> &'static str {
    "n/a"
}

/// 在 macOS 主线程安装系统睡眠、唤醒、锁屏、解锁、切屏与输入法切换观察者（进程内仅安装一次）
#[cfg(target_os = "macos")]
pub fn install_macos_observers(app: tauri::AppHandle) {
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::{define_class, msg_send, sel, AnyThread, MainThreadMarker};
    use objc2_app_kit::{
        NSApplicationDidBecomeActiveNotification, NSApplicationDidChangeScreenParametersNotification,
        NSApplicationDidResignActiveNotification, NSWorkspace, NSWorkspaceDidWakeNotification,
        NSWorkspaceScreensDidSleepNotification, NSWorkspaceScreensDidWakeNotification,
        NSWorkspaceSessionDidBecomeActiveNotification,
        NSWorkspaceSessionDidResignActiveNotification, NSWorkspaceWillSleepNotification,
    };
    use objc2_foundation::{
        NSDistributedNotificationCenter, NSNotification, NSNotificationCenter, NSObject,
        NSObjectProtocol, NSString,
    };
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::OnceLock;

    static OBSERVERS_INSTALLED: AtomicBool = AtomicBool::new(false);
    static OBSERVER_APP_HANDLE: OnceLock<tauri::AppHandle> = OnceLock::new();
    let _ = OBSERVER_APP_HANDLE.set(app);

    define_class!(
        #[unsafe(super(NSObject))]
        #[name = "AnchorHotkeyDiagObserver"]
        struct AnchorHotkeyDiagObserver;

        unsafe impl NSObjectProtocol for AnchorHotkeyDiagObserver {}

        impl AnchorHotkeyDiagObserver {
            /// 统一接收系统通知并写入轻量诊断日志；显示器拓扑变更时触发闲置预热面板重建（F-046）
            #[unsafe(method(handleNotification:))]
            fn handle_notification(&self, notification: &NSNotification) {
                objc2::rc::autoreleasepool(|_| {
                    let name = notification.name().to_string();
                    record_os_notification(&name);
                    if name == "NSApplicationDidChangeScreenParametersNotification" {
                        if let Some(app_handle) = OBSERVER_APP_HANDLE.get() {
                            crate::on_macos_screen_parameters_changed(app_handle);
                        }
                    }
                });
            }
        }
    );

    if MainThreadMarker::new().is_none() {
        log_event("OBSERVER_INIT", "skipped=not_main_thread");
        return;
    }
    if OBSERVERS_INSTALLED
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }

    let observer: Retained<AnchorHotkeyDiagObserver> =
        unsafe { msg_send![AnchorHotkeyDiagObserver::alloc(), init] };
    let observer_obj: &AnyObject = observer.as_ref();
    let selector = sel!(handleNotification:);

    // 1. 监听 NSWorkspace 睡眠、唤醒、息屏与会话切换通知（使用系统导出强类型常量）
    let ws_center = NSWorkspace::sharedWorkspace().notificationCenter();
    unsafe {
        let workspace_events = [
            NSWorkspaceWillSleepNotification,
            NSWorkspaceDidWakeNotification,
            NSWorkspaceScreensDidSleepNotification,
            NSWorkspaceScreensDidWakeNotification,
            NSWorkspaceSessionDidResignActiveNotification,
            NSWorkspaceSessionDidBecomeActiveNotification,
        ];
        for notif_name in workspace_events {
            ws_center.addObserver_selector_name_object(
                observer_obj,
                selector,
                Some(notif_name),
                None,
            );
        }
    }

    // 2. 监听应用焦点与外接显示器拓扑变更通知
    let default_center = NSNotificationCenter::defaultCenter();
    unsafe {
        let app_events = [
            NSApplicationDidBecomeActiveNotification,
            NSApplicationDidResignActiveNotification,
            NSApplicationDidChangeScreenParametersNotification,
        ];
        for notif_name in app_events {
            default_center.addObserver_selector_name_object(
                observer_obj,
                selector,
                Some(notif_name),
                None,
            );
        }
    }

    // 3. 监听系统锁屏、解锁与输入法源切换分布式通知
    let dist_center = NSDistributedNotificationCenter::defaultCenter();
    let distributed_events = [
        "com.apple.screenIsLocked",
        "com.apple.screenIsUnlocked",
        "com.apple.Carbon.TISNotifySelectedKeyboardInputSourceChanged",
    ];
    for name in distributed_events {
        let ns_name = NSString::from_str(name);
        unsafe {
            dist_center.addObserver_selector_name_object(
                observer_obj,
                selector,
                Some(&ns_name),
                None,
            );
        }
    }

    // NSNotificationCenter 仅持有观察者的非强引用，进程存活期内保持观察者常驻避免悬空回调
    std::mem::forget(observer);
    log_event(
        "OBSERVER_INIT",
        "installed workspace(6) app(3) distributed(3)",
    );
}

/// 非 macOS 平台的占位实现
#[cfg(not(target_os = "macos"))]
pub fn install_macos_observers(_app: tauri::AppHandle) {}
