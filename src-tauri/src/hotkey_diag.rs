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

#[cfg(target_os = "macos")]
static SYSTEM_SLEEPING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
#[cfg(target_os = "macos")]
static SCREENS_ASLEEP: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
#[cfg(target_os = "macos")]
static PENDING_TOPOLOGY_RECHECK: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);
#[cfg(target_os = "macos")]
static WAKE_RECHECK_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
#[cfg(target_os = "macos")]
static LAST_SCREEN_TOPOLOGY: OnceLock<Mutex<Option<String>>> = OnceLock::new();

/// 获取最近一次已确认的显示器拓扑签名存储锁
#[cfg(target_os = "macos")]
fn last_screen_topology() -> &'static Mutex<Option<String>> {
    LAST_SCREEN_TOPOLOGY.get_or_init(|| Mutex::new(None))
}

/// 查询 macOS 当前是否处于系统休眠或显示器息屏状态（休眠与息屏期间禁止销毁或重建预热面板）
#[cfg(target_os = "macos")]
pub fn is_macos_sleeping_or_display_asleep() -> bool {
    use std::sync::atomic::Ordering;
    SYSTEM_SLEEPING.load(Ordering::Acquire) || SCREENS_ASLEEP.load(Ordering::Acquire)
}

/// 标记休眠/超时期间存在待复核的屏幕拓扑变更，待系统与屏幕完全唤醒后触发一次安全重建
#[cfg(target_os = "macos")]
pub fn mark_pending_topology_recheck() {
    PENDING_TOPOLOGY_RECHECK.store(true, std::sync::atomic::Ordering::Release);
}

/// 在主线程采集当前显示器拓扑签名（名称 + 逻辑坐标与尺寸 + 物理后备像素尺寸），用于过滤 EDR/亮暗动画触发的伪屏幕变更风暴
#[cfg(target_os = "macos")]
fn capture_screen_topology_signature(mtm: objc2::MainThreadMarker) -> Option<String> {
    use objc2_app_kit::NSScreen;
    let screens = NSScreen::screens(mtm);
    if screens.count() == 0 {
        return None;
    }
    let mut parts: Vec<String> = Vec::with_capacity(screens.count());
    for screen in screens.iter() {
        let frame = screen.frame();
        let backing = screen.convertRectToBacking(frame);
        let name = screen.localizedName().to_string();
        parts.push(format!(
            "{name}@{:.0},{:.0}:{:.0}x{:.0}({:.0}x{:.0})",
            frame.origin.x.round(),
            frame.origin.y.round(),
            frame.size.width.round(),
            frame.size.height.round(),
            backing.size.width.round(),
            backing.size.height.round(),
        ));
    }
    parts.sort();
    Some(parts.join("|"))
}

/// 在系统与显示器均唤醒后延迟 500ms 复核显示器拓扑，若休眠期间发生过屏幕变更或拓扑与休眠前不一致则触发单次安全重建
#[cfg(target_os = "macos")]
fn schedule_wake_topology_recheck(app: &AppHandle) {
    use std::sync::atomic::Ordering;
    let seq = WAKE_RECHECK_SEQ.fetch_add(1, Ordering::AcqRel) + 1;
    let app_c = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        if WAKE_RECHECK_SEQ.load(Ordering::Acquire) != seq || is_macos_sleeping_or_display_asleep() {
            return;
        }
        let app_main = app_c.clone();
        let _ = app_c.run_on_main_thread(move || {
            if WAKE_RECHECK_SEQ.load(Ordering::Acquire) != seq
                || is_macos_sleeping_or_display_asleep()
            {
                return;
            }
            let Some(mtm) = objc2::MainThreadMarker::new() else {
                return;
            };
            let Some(current_sig) = capture_screen_topology_signature(mtm) else {
                PENDING_TOPOLOGY_RECHECK.store(true, Ordering::Release);
                return;
            };
            let changed = {
                let mut guard = last_screen_topology()
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                let diff = guard.as_deref() != Some(current_sig.as_str());
                if diff {
                    *guard = Some(current_sig.clone());
                }
                diff
            };
            let had_pending = PENDING_TOPOLOGY_RECHECK.swap(false, Ordering::AcqRel);
            if changed || had_pending {
                log_event(
                    "WAKE_TOPOLOGY_RECHECK",
                    &format!("changed={changed} had_pending={had_pending} screens={current_sig}"),
                );
                crate::on_macos_screen_parameters_changed(&app_main);
            }
        });
    });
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
            /// 统一接收系统通知并执行休眠门控与显示器拓扑去重；仅在系统清醒且显示器拓扑真实变化时触发闲置预热面板重建（F-046）
            #[unsafe(method(handleNotification:))]
            fn handle_notification(&self, notification: &NSNotification) {
                objc2::rc::autoreleasepool(|_| {
                    let name = notification.name().to_string();
                    match name.as_str() {
                        "NSWorkspaceWillSleepNotification" => {
                            SYSTEM_SLEEPING.store(true, Ordering::Release);
                            WAKE_RECHECK_SEQ.fetch_add(1, Ordering::AcqRel);
                            if crate::cancel_pending_macos_screen_rebuild() {
                                PENDING_TOPOLOGY_RECHECK.store(true, Ordering::Release);
                            }
                            record_os_notification(&name);
                        }
                        "NSWorkspaceScreensDidSleepNotification" => {
                            SCREENS_ASLEEP.store(true, Ordering::Release);
                            WAKE_RECHECK_SEQ.fetch_add(1, Ordering::AcqRel);
                            if crate::cancel_pending_macos_screen_rebuild() {
                                PENDING_TOPOLOGY_RECHECK.store(true, Ordering::Release);
                            }
                            record_os_notification(&name);
                        }
                        "NSWorkspaceDidWakeNotification" => {
                            SYSTEM_SLEEPING.store(false, Ordering::Release);
                            record_os_notification(&name);
                            if !is_macos_sleeping_or_display_asleep() {
                                if let Some(app_handle) = OBSERVER_APP_HANDLE.get() {
                                    schedule_wake_topology_recheck(app_handle);
                                }
                            }
                        }
                        "NSWorkspaceScreensDidWakeNotification" => {
                            SCREENS_ASLEEP.store(false, Ordering::Release);
                            record_os_notification(&name);
                            if !is_macos_sleeping_or_display_asleep() {
                                if let Some(app_handle) = OBSERVER_APP_HANDLE.get() {
                                    schedule_wake_topology_recheck(app_handle);
                                }
                            }
                        }
                        "com.apple.screenIsUnlocked" => {
                            let was_sleeping = SYSTEM_SLEEPING.swap(false, Ordering::AcqRel)
                                || SCREENS_ASLEEP.swap(false, Ordering::AcqRel);
                            record_os_notification(&name);
                            if was_sleeping {
                                if let Some(app_handle) = OBSERVER_APP_HANDLE.get() {
                                    schedule_wake_topology_recheck(app_handle);
                                }
                            }
                        }
                        "NSApplicationDidChangeScreenParametersNotification" => {
                            if is_macos_sleeping_or_display_asleep() {
                                PENDING_TOPOLOGY_RECHECK.store(true, Ordering::Release);
                                return;
                            }
                            let Some(mtm) = MainThreadMarker::new() else {
                                return;
                            };
                            let Some(current_sig) = capture_screen_topology_signature(mtm) else {
                                PENDING_TOPOLOGY_RECHECK.store(true, Ordering::Release);
                                return;
                            };
                            let changed = {
                                let mut guard = last_screen_topology()
                                    .lock()
                                    .unwrap_or_else(|e| e.into_inner());
                                let diff = guard.as_deref() != Some(current_sig.as_str());
                                if diff {
                                    *guard = Some(current_sig.clone());
                                }
                                diff
                            };
                            if !changed {
                                return;
                            }
                            PENDING_TOPOLOGY_RECHECK.store(false, Ordering::Release);
                            record_os_notification(&name);
                            log_event("SCREEN_TOPOLOGY_CHANGED", &format!("screens={current_sig}"));
                            if let Some(app_handle) = OBSERVER_APP_HANDLE.get() {
                                crate::on_macos_screen_parameters_changed(app_handle);
                            }
                        }
                        _ => {
                            record_os_notification(&name);
                        }
                    }
                });
            }
        }
    );

    let Some(mtm) = MainThreadMarker::new() else {
        log_event("OBSERVER_INIT", "skipped=not_main_thread");
        return;
    };
    if OBSERVERS_INSTALLED
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }

    // 记录启动时的基线显示器拓扑签名，避免后续 EDR 亮暗过渡动画触发伪变更重建
    if let Some(initial_sig) = capture_screen_topology_signature(mtm) {
        let mut guard = last_screen_topology()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        *guard = Some(initial_sig);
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
