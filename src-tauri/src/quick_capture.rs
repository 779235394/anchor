use std::str::FromStr;
#[cfg(not(target_os = "macos"))]
use tauri::{Emitter, PhysicalPosition};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

pub const QUICK_CAPTURE_LABEL: &str = "quick-capture";

#[cfg(target_os = "macos")]
mod macos_panel {
    use super::QUICK_CAPTURE_LABEL;
    use objc2_app_kit::{NSScreen, NSWindowCollectionBehavior, NSWindowStyleMask};
    use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
    use tauri_nspanel::{tauri_panel, ManagerExt, PanelHandle, PanelLevel, WebviewWindowExt};

    tauri_panel! {
        panel!(QuickCapturePanel {
            config: {
                can_become_key_window: true,
                is_floating_panel: true
            }
        })
    }

    fn apply_panel_overlay_style(panel: &PanelHandle<tauri::Wry>) {
        panel.set_floating_panel(true);
        panel.set_hides_on_deactivate(false);
        panel.set_works_when_modal(true);
        panel.set_released_when_closed(false);
        panel.set_transparent(true);
        panel.set_has_shadow(true);
        // NonactivatingPanel is required by macOS WindowServer so the panel can float directly
        // over another app's native Fullscreen Space without forcing a Space switch.
        let _ = panel.add_style_mask(NSWindowStyleMask::NonactivatingPanel);
        // NSStatusWindowLevel (25) floats above native fullscreen apps & menu bar while staying
        // below macOS Chinese Pinyin IME candidate windows (101).
        panel.set_level(PanelLevel::Status.value());
        panel.set_collection_behavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::FullScreenAuxiliary
                | NSWindowCollectionBehavior::Stationary
                | NSWindowCollectionBehavior::IgnoresCycle
                | NSWindowCollectionBehavior::from_bits_retain(1 << 18),
        );
    }

    fn position_panel_on_cursor_screen(panel: &PanelHandle<tauri::Wry>) {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let mouse = NSEvent::mouseLocation();
        let screens = NSScreen::screens(mtm);
        let mut target_frame = NSScreen::mainScreen(mtm).map(|s| s.visibleFrame());
        for screen in screens.iter() {
            let frame = screen.frame();
            if mouse.x >= frame.origin.x
                && mouse.x <= frame.origin.x + frame.size.width
                && mouse.y >= frame.origin.y
                && mouse.y <= frame.origin.y + frame.size.height
            {
                target_frame = Some(screen.visibleFrame());
                break;
            }
        }

        if let Some(vis) = target_frame {
            let ns_panel = panel.as_panel();
            let win_frame = ns_panel.frame();
            let x = vis.origin.x + (vis.size.width - win_frame.size.width) / 2.0;
            // AppKit origin is bottom-left; place card ~20% down from top of active screen.
            let y = (vis.origin.y + vis.size.height * 0.80 - win_frame.size.height)
                .max(vis.origin.y + 24.0);
            ns_panel.setFrameOrigin(NSPoint::new(x, y));
        }
    }

    /// 在主线程将快捷记录窗口转换为跨全屏 NSPanel（若窗口正处于销毁流程则直接跳过，防止破坏 KVO 类指针）
    pub fn ensure_panel_on_main(
        app: &AppHandle,
        win: &WebviewWindow,
    ) -> Option<PanelHandle<tauri::Wry>> {
        if crate::is_window_destroying(QUICK_CAPTURE_LABEL) {
            return None;
        }
        if let Ok(existing) = app.get_webview_panel(QUICK_CAPTURE_LABEL) {
            return Some(existing);
        }
        match win.to_panel::<QuickCapturePanel>() {
            Ok(panel) => {
                apply_panel_overlay_style(&panel);
                Some(panel)
            }
            Err(err) => {
                eprintln!("[Anchor] Failed to convert quick-capture to NSPanel: {err}");
                None
            }
        }
    }

    pub fn toggle_panel_on_main(app: &AppHandle, win: &WebviewWindow) {
        let Some(panel) = ensure_panel_on_main(app, win) else {
            crate::hotkey_diag::log_event("ACTION_QC_PANEL", "ensure_panel_failed"); // [DEBUG-hk91]
            return;
        };

        // Pinned on top: if visible & already key, toggle it away; if visible while user is
        // working in another app, bring key focus straight back to it.
        let was_visible = panel.is_visible();
        let was_key = panel.as_panel().isKeyWindow();
        if was_visible && was_key {
            crate::hotkey_diag::log_event("ACTION_QC_PANEL", "action=hide was_vis=true was_key=true"); // [DEBUG-hk91]
            panel.hide();
            return;
        }

        apply_panel_overlay_style(&panel);
        position_panel_on_cursor_screen(&panel);
        panel.order_front_regardless();
        panel.show_and_make_key();
        crate::hotkey_diag::log_event(
            "ACTION_QC_PANEL",
            &format!("action=show was_vis={was_visible} was_key={was_key}"),
        ); // [DEBUG-hk91]
        let _ = app.emit_to(QUICK_CAPTURE_LABEL, "quick-capture://shown", ());
    }

    pub fn hide_panel_on_main(app: &AppHandle, win: &WebviewWindow) {
        if let Ok(panel) = app.get_webview_panel(QUICK_CAPTURE_LABEL) {
            panel.hide();
        } else {
            let _ = win.hide();
        }
    }

    /// 在主线程安全销毁闲置隐藏的快捷记录 NSPanel（先确认当前不可见并登记销毁门控，再 `panel.to_window()` 还原 NSWindow 并 `destroy()`）
    pub fn destroy_panel_on_main(app: &AppHandle) -> crate::MainDestroyStart {
        if crate::is_window_destroying(QUICK_CAPTURE_LABEL) {
            return crate::MainDestroyStart::AlreadyDestroying;
        }
        let existing_panel = app.get_webview_panel(QUICK_CAPTURE_LABEL).ok();
        if let Some(ref panel) = existing_panel {
            if panel.is_visible() {
                return crate::MainDestroyStart::SkippedActive;
            }
        } else if let Some(win) = app.get_webview_window(QUICK_CAPTURE_LABEL) {
            if win.is_visible().unwrap_or(false) {
                return crate::MainDestroyStart::SkippedActive;
            }
        } else {
            return crate::MainDestroyStart::NotPresent;
        }

        if !crate::try_begin_window_destroy(QUICK_CAPTURE_LABEL) {
            return crate::MainDestroyStart::AlreadyDestroying;
        }

        let win_to_destroy = if let Some(panel) = existing_panel {
            panel.hide();
            let converted = panel.to_window();
            drop(panel);
            converted
        } else {
            app.get_webview_window(QUICK_CAPTURE_LABEL)
        };
        if let Some(win) = win_to_destroy {
            let _ = win.hide();
            if win.destroy().is_ok() {
                return crate::MainDestroyStart::Initiated;
            }
        }
        crate::abort_window_destroy(QUICK_CAPTURE_LABEL);
        crate::MainDestroyStart::NotPresent
    }
}

/// 供 macOS 屏幕变更事件驱动重建协调器在主线程销毁闲置快捷记录面板的入口
#[cfg(target_os = "macos")]
pub fn destroy_panel_on_main_for_rebuild(app: &AppHandle) -> crate::MainDestroyStart {
    macos_panel::destroy_panel_on_main(app)
}

/// 在 Windows 上根据当前鼠标所在显示器的工作区（排除任务栏）精准定位快捷记录浮窗
#[cfg(target_os = "windows")]
fn position_spotlight_window(win: &WebviewWindow) {
    use windows_sys::Win32::Foundation::{POINT, RECT};
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;

    if let Ok(size) = win.outer_size() {
        let mut pt = POINT { x: 0, y: 0 };
        let has_cursor = unsafe { GetCursorPos(&mut pt) != 0 };
        if has_cursor {
            let hmon = unsafe { MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST) };
            if !hmon.is_null() {
                let mut info = MONITORINFO {
                    cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                    rcMonitor: RECT {
                        left: 0,
                        top: 0,
                        right: 0,
                        bottom: 0,
                    },
                    rcWork: RECT {
                        left: 0,
                        top: 0,
                        right: 0,
                        bottom: 0,
                    },
                    dwFlags: 0,
                };
                if unsafe { GetMonitorInfoW(hmon, &mut info) != 0 } {
                    let work = info.rcWork;
                    let work_w = (work.right - work.left).max(1);
                    let work_h = (work.bottom - work.top).max(1);
                    let win_w = size.width as i32;
                    let win_h = size.height as i32;
                    let max_x = (work.right - win_w).max(work.left);
                    let max_y = (work.bottom - win_h).max(work.top);
                    let x = (work.left + (work_w - win_w) / 2).clamp(work.left, max_x);
                    let y = (work.top + ((work_h as f64) * 0.20) as i32).clamp(work.top, max_y);
                    let _ = win.set_position(PhysicalPosition::new(x, y));
                    return;
                }
            }
        }
    }

    let monitor = win
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| win.primary_monitor().ok().flatten());

    if let (Some(mon), Ok(size)) = (monitor, win.outer_size()) {
        let mon_pos = mon.position();
        let mon_size = mon.size();
        let x = mon_pos.x + ((mon_size.width as i32 - size.width as i32) / 2);
        let y = mon_pos.y + ((mon_size.height as f64 * 0.20) as i32);
        let _ = win.set_position(PhysicalPosition::new(x, y));
    } else {
        let _ = win.center();
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn position_spotlight_window(win: &WebviewWindow) {
    let monitor = win
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| win.primary_monitor().ok().flatten());

    if let (Some(mon), Ok(size)) = (monitor, win.outer_size()) {
        let mon_pos = mon.position();
        let mon_size = mon.size();
        let x = mon_pos.x + ((mon_size.width as i32 - size.width as i32) / 2);
        let y = mon_pos.y + ((mon_size.height as f64 * 0.20) as i32);
        let _ = win.set_position(PhysicalPosition::new(x, y));
    } else {
        let _ = win.center();
    }
}

/// 串行化快捷记录窗口创建，避免延迟预热与全局热键并发建窗触发重名冲突
static QUICK_CAPTURE_WINDOW_LOCK: std::sync::OnceLock<std::sync::Mutex<()>> =
    std::sync::OnceLock::new();

/// 串行化确保快捷记录浮窗已就绪；若旧窗口正在执行异步销毁，先等待 `WindowEvent::Destroyed` 落定后再创建或复用
pub fn ensure_quick_capture_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    let _create_guard = QUICK_CAPTURE_WINDOW_LOCK
        .get_or_init(|| std::sync::Mutex::new(()))
        .lock()
        .unwrap_or_else(|e| e.into_inner());

    if !crate::wait_until_window_not_destroying(
        QUICK_CAPTURE_LABEL,
        std::time::Duration::from_secs(5),
    ) {
        return Err("快捷记录窗口正在销毁，等待超时".to_string());
    }

    if let Some(win) = app.get_webview_window(QUICK_CAPTURE_LABEL) {
        #[cfg(not(target_os = "macos"))]
        {
            let _ = win.set_always_on_top(true);
            let _ = win.set_visible_on_all_workspaces(true);
        }
        #[cfg(target_os = "macos")]
        {
            let app_clone = app.clone();
            let win_clone = win.clone();
            let _ = app.run_on_main_thread(move || {
                let _ = macos_panel::ensure_panel_on_main(&app_clone, &win_clone);
            });
        }
        return Ok(win);
    }

    let win = WebviewWindowBuilder::new(
        app,
        QUICK_CAPTURE_LABEL,
        WebviewUrl::App("index.html#quick-capture".into()),
    )
    .title("Anchor Quick Capture")
    .inner_size(560.0, 268.0)
    .resizable(false)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .visible_on_all_workspaces(true)
    .skip_taskbar(true)
    .visible(false)
    .center()
    .build()
    .map_err(|e| format!("Failed to create quick-capture window: {e}"))?;

    #[cfg(target_os = "macos")]
    {
        let app_clone = app.clone();
        let win_clone = win.clone();
        let _ = app.run_on_main_thread(move || {
            let _ = macos_panel::ensure_panel_on_main(&app_clone, &win_clone);
        });
    }

    Ok(win)
}

pub fn toggle_quick_capture_window(app: &AppHandle) -> Result<(), String> {
    let win = ensure_quick_capture_window(app)?;

    #[cfg(target_os = "macos")]
    {
        let app_clone = app.clone();
        let win_clone = win.clone();
        let _ = app.run_on_main_thread(move || {
            macos_panel::toggle_panel_on_main(&app_clone, &win_clone);
        });
        return Ok(());
    }

    #[cfg(not(target_os = "macos"))]
    {
        if win.is_visible().unwrap_or(false) && win.is_focused().unwrap_or(false) {
            return hide_quick_capture_window(app);
        }
        let _ = win.set_visible_on_all_workspaces(true);
        let _ = win.set_always_on_top(true);
        position_spotlight_window(&win);
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_always_on_top(true);
        let _ = win.set_focus();
        let _ = app.emit_to(QUICK_CAPTURE_LABEL, "quick-capture://shown", ());
        Ok(())
    }
}

pub fn hide_quick_capture_window(app: &AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(QUICK_CAPTURE_LABEL) {
        #[cfg(target_os = "macos")]
        {
            let app_clone = app.clone();
            let win_clone = win.clone();
            let _ = app.run_on_main_thread(move || {
                macos_panel::hide_panel_on_main(&app_clone, &win_clone);
            });
            return Ok(());
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = win.hide();
        }
    }
    Ok(())
}

/// 关闭快捷记录功能开关时，在主线程二次核查开关仍关闭且窗口处于隐藏状态后安全销毁渲染窗口，释放 WebView 内存
pub fn destroy_quick_capture_window(
    app: &AppHandle,
    should_destroy: impl FnOnce(&AppHandle) -> bool + Send + 'static,
) {
    if app.get_webview_window(QUICK_CAPTURE_LABEL).is_none() {
        return;
    }
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        if !should_destroy(&app_clone) {
            return;
        }
        #[cfg(target_os = "macos")]
        {
            let _ = macos_panel::destroy_panel_on_main(&app_clone);
        }
        #[cfg(not(target_os = "macos"))]
        {
            if let Some(win) = app_clone.get_webview_window(QUICK_CAPTURE_LABEL) {
                if win.is_visible().unwrap_or(false) {
                    return;
                }
                if crate::try_begin_window_destroy(QUICK_CAPTURE_LABEL) {
                    let _ = win.hide();
                    if win.destroy().is_err() {
                        crate::abort_window_destroy(QUICK_CAPTURE_LABEL);
                    }
                }
            }
        }
    });
}

pub fn register_global_shortcut(app: &AppHandle, shortcut_str: &str) -> Result<(), String> {
    let trimmed = shortcut_str.trim();
    if trimmed.is_empty() {
        return Err("快捷键不能为空".to_string());
    }

    let parsed = Shortcut::from_str(trimmed)
        .map_err(|e| format!("快捷键格式无效（{trimmed}）：{e}"))?;
    let combo_log = trimmed.to_string(); // [DEBUG-hk91]

    app.global_shortcut()
        .on_shortcut(parsed, move |app_handle, _shortcut, event| {
            let state_label = match event.state() {
                ShortcutState::Pressed => "Pressed",
                ShortcutState::Released => "Released",
            };
            crate::hotkey_diag::record_hotkey_callback("quick_capture", &combo_log, state_label); // [DEBUG-hk91]
            if event.state() == ShortcutState::Pressed {
                let app_c = app_handle.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    if let Err(err) = toggle_quick_capture_window(&app_c) {
                        crate::hotkey_diag::log_event("ACTION_QC_ERR", &err); // [DEBUG-hk91]
                    }
                });
            }
        })
        .map_err(|e| format!("快捷键「{trimmed}」注册失败，可能已被系统或其他应用占用：{e}"))
}

pub fn register_sticky_global_shortcut(app: &AppHandle, shortcut_str: &str) -> Result<(), String> {
    let trimmed = shortcut_str.trim();
    if trimmed.is_empty() {
        return Err("快捷键不能为空".to_string());
    }

    let parsed = Shortcut::from_str(trimmed)
        .map_err(|e| format!("快捷键格式无效（{trimmed}）：{e}"))?;
    let combo_log = trimmed.to_string(); // [DEBUG-hk91]

    app.global_shortcut()
        .on_shortcut(parsed, move |app_handle, _shortcut, event| {
            let state_label = match event.state() {
                ShortcutState::Pressed => "Pressed",
                ShortcutState::Released => "Released",
            };
            crate::hotkey_diag::record_hotkey_callback("sticky", &combo_log, state_label); // [DEBUG-hk91]
            if event.state() == ShortcutState::Pressed {
                crate::create_and_open_sticky_from_tray(app_handle);
            }
        })
        .map_err(|e| format!("快捷键「{trimmed}」注册失败，可能已被系统或其他应用占用：{e}"))
}

pub fn register_clipboard_global_shortcut(app: &AppHandle, shortcut_str: &str) -> Result<(), String> {
    let trimmed = shortcut_str.trim();
    if trimmed.is_empty() {
        return Err("快捷键不能为空".to_string());
    }

    let parsed = Shortcut::from_str(trimmed)
        .map_err(|e| format!("快捷键格式无效（{trimmed}）：{e}"))?;
    let combo_log = trimmed.to_string(); // [DEBUG-hk91]

    app.global_shortcut()
        .on_shortcut(parsed, move |app_handle, _shortcut, event| {
            let state_label = match event.state() {
                ShortcutState::Pressed => "Pressed",
                ShortcutState::Released => "Released",
            };
            crate::hotkey_diag::record_hotkey_callback("clipboard", &combo_log, state_label); // [DEBUG-hk91]
            if event.state() == ShortcutState::Pressed {
                crate::trigger_clipboard_from_shortcut(app_handle);
            }
        })
        .map_err(|e| format!("快捷键「{trimmed}」注册失败，可能已被系统或其他应用占用：{e}"))
}

pub fn register_screenshot_global_shortcut(
    app: &AppHandle,
    shortcut_str: &str,
) -> Result<(), String> {
    let trimmed = shortcut_str.trim();
    if trimmed.is_empty() {
        return Err("快捷键不能为空".to_string());
    }

    let parsed = Shortcut::from_str(trimmed)
        .map_err(|e| format!("快捷键格式无效（{trimmed}）：{e}"))?;
    let combo_log = trimmed.to_string(); // [DEBUG-hk91]

    app.global_shortcut()
        .on_shortcut(parsed, move |app_handle, _shortcut, event| {
            let state_label = match event.state() {
                ShortcutState::Pressed => "Pressed",
                ShortcutState::Released => "Released",
            };
            crate::hotkey_diag::record_hotkey_callback("screenshot", &combo_log, state_label); // [DEBUG-hk91]
            if event.state() == ShortcutState::Pressed {
                crate::trigger_screenshot_from_shortcut(app_handle);
            }
        })
        .map_err(|e| format!("快捷键「{trimmed}」注册失败，可能已被系统或其他应用占用：{e}"))
}

#[derive(Debug, Clone, Default)]
pub struct GlobalShortcutsSpec {
    pub quick_capture: (String, bool),
    pub sticky: (String, bool),
    pub clipboard: (String, bool),
    pub screenshot: (String, bool),
}

/// 校验四组全局快捷键语法合法性，并基于解析后的 Shortcut 语义结构执行等价去重（忽略修饰键顺序与别名差异）
pub fn validate_global_shortcuts(spec: &GlobalShortcutsSpec) -> Result<(), String> {
    let entries: [(&str, &str, bool); 4] = [
        ("快捷记录", spec.quick_capture.0.trim(), spec.quick_capture.1),
        ("桌面便签", spec.sticky.0.trim(), spec.sticky.1),
        ("剪贴板历史", spec.clipboard.0.trim(), spec.clipboard.1),
        ("区域截图", spec.screenshot.0.trim(), spec.screenshot.1),
    ];

    let mut parsed_active: Vec<(&str, Shortcut)> = Vec::with_capacity(entries.len());
    for (label, combo, enabled) in entries {
        if enabled && !combo.is_empty() {
            let parsed = Shortcut::from_str(combo)
                .map_err(|e| format!("{label}快捷键格式无效（{combo}）：{e}"))?;
            parsed_active.push((label, parsed));
        }
    }

    for i in 0..parsed_active.len() {
        let (label_a, sc_a) = parsed_active[i];
        for &(label_b, sc_b) in &parsed_active[(i + 1)..] {
            if sc_a == sc_b {
                return Err(format!(
                    "{label_a}与{label_b}的全局快捷键不能相同，请换一个快捷键"
                ));
            }
        }
    }

    Ok(())
}

fn register_spec_best_effort(app: &AppHandle, spec: &GlobalShortcutsSpec) -> Result<(), String> {
    if spec.quick_capture.1 && !spec.quick_capture.0.trim().is_empty() {
        register_global_shortcut(app, &spec.quick_capture.0)?;
    }
    if spec.sticky.1 && !spec.sticky.0.trim().is_empty() {
        register_sticky_global_shortcut(app, &spec.sticky.0)?;
    }
    if spec.clipboard.1 && !spec.clipboard.0.trim().is_empty() {
        register_clipboard_global_shortcut(app, &spec.clipboard.0)?;
    }
    if spec.screenshot.1 && !spec.screenshot.0.trim().is_empty() {
        register_screenshot_global_shortcut(app, &spec.screenshot.0)?;
    }
    Ok(())
}

/// Atomically reconciles ALL FOUR global shortcuts (Quick Capture + New Sticky Note +
/// Clipboard Clothesline + Area Screenshot), rejecting duplicates and rolling back cleanly
/// if OS registration fails.
pub fn sync_all_global_shortcuts(
    app: &AppHandle,
    prev: &GlobalShortcutsSpec,
    next: &GlobalShortcutsSpec,
) -> Result<(), String> {
    validate_global_shortcuts(next)?;

    crate::hotkey_diag::log_event(
        "SYNC_SHORTCUTS_START",
        &format!(
            "prev=[{}] next=[{}]",
            crate::hotkey_diag::format_spec(prev),
            crate::hotkey_diag::format_spec(next)
        ),
    ); // [DEBUG-hk91]

    let unreg_res = app.global_shortcut().unregister_all();
    if let Err(ref unreg_err) = unreg_res {
        crate::hotkey_diag::log_event("SYNC_UNREG_WARN", &format!("{unreg_err}")); // [DEBUG-hk91]
    }

    if let Err(err) = register_spec_best_effort(app, next) {
        crate::hotkey_diag::log_event("SYNC_SHORTCUTS_FAIL", &format!("err={err} rolling_back=true")); // [DEBUG-hk91]
        let _ = app.global_shortcut().unregister_all();
        let rollback_res = register_spec_best_effort(app, prev);
        if let Err(ref rb_err) = rollback_res {
            crate::hotkey_diag::log_event("SYNC_ROLLBACK_ERR", rb_err); // [DEBUG-hk91]
        }
        return Err(err);
    }

    crate::hotkey_diag::log_event("SYNC_SHORTCUTS_OK", &crate::hotkey_diag::format_spec(next)); // [DEBUG-hk91]
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_all_frontend_shortcut_recorder_formats() {
        for combo in [
            "Alt+Space",
            "Alt+Shift+Space",
            "Alt+V",
            "Alt+Shift+V",
            "Alt+Shift+A",
            "CommandOrControl+Shift+N",
            "Control+Alt+K",
            "CommandOrControl+Alt+Space",
            "Super+Shift+I",
            "Alt+F2",
        ] {
            assert!(
                Shortcut::from_str(combo).is_ok(),
                "Expected valid Tauri shortcut string: {combo}"
            );
        }
    }

    #[test]
    fn validates_four_global_shortcuts_and_rejects_duplicates() {
        let ok_spec = GlobalShortcutsSpec {
            quick_capture: ("Alt+Space".into(), true),
            sticky: ("Alt+Shift+N".into(), true),
            clipboard: ("Alt+V".into(), true),
            screenshot: ("Alt+Shift+A".into(), true),
        };
        assert!(validate_global_shortcuts(&ok_spec).is_ok());

        // Duplicate among enabled shortcuts must fail
        let dup_spec = GlobalShortcutsSpec {
            quick_capture: ("Alt+Space".into(), true),
            sticky: ("Alt+Shift+N".into(), true),
            clipboard: ("alt+shift+a".into(), true),
            screenshot: ("Alt+Shift+A".into(), true),
        };
        let err = validate_global_shortcuts(&dup_spec).unwrap_err();
        assert!(err.contains("剪贴板历史") && err.contains("区域截图"));

        // Disabled duplicate should be allowed
        let disabled_dup = GlobalShortcutsSpec {
            clipboard: ("Alt+Shift+A".into(), false),
            ..dup_spec
        };
        assert!(validate_global_shortcuts(&disabled_dup).is_ok());
    }
}
