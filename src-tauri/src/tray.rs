use crate::quick_capture::toggle_quick_capture_window;
use std::sync::Mutex;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
#[cfg(not(target_os = "macos"))]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Runtime};

pub const TRAY_ID: &str = "anchor-main-tray";
const MENU_OPEN: &str = "tray-open";
const MENU_QUICK_CAPTURE: &str = "tray-quick-capture";
const MENU_NEW_STICKY: &str = "tray-new-sticky";
const MENU_SCREENSHOT: &str = "tray-screenshot";
const MENU_CLIPBOARD: &str = "tray-clipboard";
const MENU_CLIPBOARD_PAUSE: &str = "tray-clipboard-pause";
const MENU_CLOSE_ALL_PINS: &str = "tray-close-all-pins";
const MENU_MOBILE: &str = "tray-mobile-access";
const MENU_STATUS: &str = "tray-status";
const MENU_QUIT: &str = "tray-quit";

pub struct TrayState {
    pub open_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub quick_capture_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub new_sticky_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub screenshot_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub clipboard_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub clipboard_pause_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub close_all_pins_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub clipboard_paused: Mutex<bool>,
    pub open_pin_count: Mutex<usize>,
    pub mobile_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub mobile_running: Mutex<bool>,
    pub lang: Mutex<String>,
    pub status_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub quit_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    /// 记录上次生效的托盘统计与语言，避免统计未变时重复更新系统菜单项
    pub last_badge: Mutex<Option<(usize, usize, String)>>,
}

pub fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

pub fn setup_tray(app: &AppHandle<tauri::Wry>) -> Result<TrayState, Box<dyn std::error::Error>> {
    let open_item = MenuItem::with_id(app, MENU_OPEN, "打开 Anchor 锚点", true, None::<&str>)?;
    let quick_capture_item = MenuItem::with_id(
        app,
        MENU_QUICK_CAPTURE,
        "快捷记录（灵感 / 待办）",
        true,
        None::<&str>,
    )?;
    let new_sticky_item = MenuItem::with_id(
        app,
        MENU_NEW_STICKY,
        "新建桌面便签",
        true,
        None::<&str>,
    )?;
    let screenshot_item = MenuItem::with_id(
        app,
        MENU_SCREENSHOT,
        "区域截图",
        true,
        None::<&str>,
    )?;
    let clipboard_item = MenuItem::with_id(
        app,
        MENU_CLIPBOARD,
        "剪贴板历史（晾衣绳）",
        true,
        None::<&str>,
    )?;
    let clipboard_pause_item = MenuItem::with_id(
        app,
        MENU_CLIPBOARD_PAUSE,
        "暂停剪贴板记录",
        true,
        None::<&str>,
    )?;
    let close_all_pins_item = MenuItem::with_id(
        app,
        MENU_CLOSE_ALL_PINS,
        "关闭全部屏幕贴图（0）",
        false,
        None::<&str>,
    )?;
    let mobile_item = MenuItem::with_id(
        app,
        MENU_MOBILE,
        "手机访问（扫码）",
        true,
        None::<&str>,
    )?;
    let status_item = MenuItem::with_id(app, MENU_STATUS, "今日待办：0", false, None::<&str>)?;
    let sep_tools = PredefinedMenuItem::separator(app)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, MENU_QUIT, "退出 Anchor", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &open_item,
            &quick_capture_item,
            &new_sticky_item,
            &sep_tools,
            &screenshot_item,
            &clipboard_item,
            &clipboard_pause_item,
            &close_all_pins_item,
            &mobile_item,
            &status_item,
            &sep,
            &quit_item,
        ],
    )?;

    // Use crisp full-color Anchor product icon consistently across macOS menu bar & Windows tray.
    #[cfg(target_os = "macos")]
    let icon_bytes: &[u8] = include_bytes!("../icons/tray-icon.png");
    #[cfg(not(target_os = "macos"))]
    let icon_bytes: &[u8] = include_bytes!("../icons/64x64.png");

    let tray_icon = Image::from_bytes(icon_bytes)?;

    // macOS 菜单栏图标遵循系统习惯：左键直接弹出菜单；Windows/其他平台保持左键切主窗显隐、右键弹菜单
    let show_menu_on_left = cfg!(target_os = "macos");

    let builder = TrayIconBuilder::with_id(TRAY_ID)
        .icon(tray_icon)
        .menu(&menu)
        .tooltip("Anchor 锚点")
        .show_menu_on_left_click(show_menu_on_left)
        .on_menu_event(|app, event| {
            let spec = crate::current_shortcuts_spec(app);
            crate::hotkey_diag::log_tray_snapshot(
                app,
                &format!("menu:{}", event.id.as_ref()),
                spec.as_ref(),
            ); // [DEBUG-hk91]
            match event.id.as_ref() {
            MENU_OPEN => show_main_window(app),
            MENU_QUICK_CAPTURE => {
                let app_handle = app.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    let _ = toggle_quick_capture_window(&app_handle);
                });
            }
            MENU_NEW_STICKY => {
                crate::create_and_open_sticky_from_tray(app);
            }
            MENU_SCREENSHOT => {
                crate::trigger_screenshot_from_shortcut(app);
            }
            MENU_CLIPBOARD => {
                crate::trigger_clipboard_from_shortcut(app);
            }
            MENU_CLIPBOARD_PAUSE => {
                if let Some(cb) = app.try_state::<std::sync::Arc<crate::clipboard_monitor::ClipboardRuntime>>() {
                    let next = !cb.is_paused();
                    cb.set_paused(app, next);
                }
            }
            MENU_CLOSE_ALL_PINS => {
                crate::close_all_screen_pins_from_tray(app);
            }
            MENU_MOBILE => {
                if let Some(mobile) = app.try_state::<crate::mobile_server::MobileServerState>() {
                    if mobile.is_running() {
                        let _ = mobile.stop();
                        return;
                    }
                }
                show_main_window(app);
                let _ = app.emit_to("main", "workspace://open-mobile-modal", ());
            }
            MENU_QUIT => {
                crate::request_graceful_exit(app);
            }
            _ => {}
            }
        });

    #[cfg(not(target_os = "macos"))]
    let builder = builder.on_tray_icon_event(|tray, event| {
        if let TrayIconEvent::Click {
            button: MouseButton::Left,
            button_state: MouseButtonState::Up,
            ..
        } = event
        {
            let app = tray.app_handle();
            let spec = crate::current_shortcuts_spec(app);
            crate::hotkey_diag::log_tray_snapshot(app, "tray_left_click", spec.as_ref()); // [DEBUG-hk91]
            if let Some(win) = app.get_webview_window("main") {
                if win.is_visible().unwrap_or(false) && win.is_focused().unwrap_or(false) {
                    let _ = win.hide();
                } else {
                    show_main_window(app);
                }
            }
        }
    });

    #[cfg(target_os = "macos")]
    let builder = builder.icon_as_template(false);

    builder.build(app)?;

    Ok(TrayState {
        open_item: Mutex::new(Some(open_item)),
        quick_capture_item: Mutex::new(Some(quick_capture_item)),
        new_sticky_item: Mutex::new(Some(new_sticky_item)),
        screenshot_item: Mutex::new(Some(screenshot_item)),
        clipboard_item: Mutex::new(Some(clipboard_item)),
        clipboard_pause_item: Mutex::new(Some(clipboard_pause_item)),
        close_all_pins_item: Mutex::new(Some(close_all_pins_item)),
        clipboard_paused: Mutex::new(false),
        open_pin_count: Mutex::new(0),
        mobile_item: Mutex::new(Some(mobile_item)),
        mobile_running: Mutex::new(false),
        lang: Mutex::new("zh".to_string()),
        status_item: Mutex::new(Some(status_item)),
        quit_item: Mutex::new(Some(quit_item)),
        last_badge: Mutex::new(None),
    })
}

fn format_clipboard_pause_label(paused: bool, en: bool) -> &'static str {
    if paused {
        if en {
            "Resume Clipboard History"
        } else {
            "恢复剪贴板记录"
        }
    } else if en {
        "Pause Clipboard History"
    } else {
        "暂停剪贴板记录"
    }
}

fn format_close_pins_label(count: usize, en: bool) -> String {
    if en {
        format!("Close All Screen Pins ({count})")
    } else {
        format!("关闭全部屏幕贴图（{count}）")
    }
}

pub fn update_tray_clipboard_paused(app: &AppHandle<tauri::Wry>, paused: bool) {
    if let Some(state) = app.try_state::<TrayState>() {
        if let Ok(mut guard) = state.clipboard_paused.lock() {
            *guard = paused;
        }
        let en = state
            .lang
            .lock()
            .map(|l| l.as_str() == "en")
            .unwrap_or(false);
        if let Ok(guard) = state.clipboard_pause_item.lock() {
            if let Some(item) = guard.as_ref() {
                let _ = item.set_text(format_clipboard_pause_label(paused, en));
            }
        }
    }
}

pub fn update_tray_pin_count(app: &AppHandle<tauri::Wry>, count: usize) {
    if let Some(state) = app.try_state::<TrayState>() {
        if let Ok(mut guard) = state.open_pin_count.lock() {
            *guard = count;
        }
        let en = state
            .lang
            .lock()
            .map(|l| l.as_str() == "en")
            .unwrap_or(false);
        if let Ok(guard) = state.close_all_pins_item.lock() {
            if let Some(item) = guard.as_ref() {
                let _ = item.set_text(format_close_pins_label(count, en));
                let _ = item.set_enabled(count > 0);
            }
        }
    }
}

fn format_mobile_menu_label(running: bool, en: bool) -> &'static str {
    if running {
        if en {
            "Mobile Access: Running (Click to Stop)"
        } else {
            "手机访问：运行中（点击停止）"
        }
    } else if en {
        "Mobile Access (QR Code)"
    } else {
        "手机访问（扫码）"
    }
}

pub fn update_tray_mobile_status(app: &AppHandle<tauri::Wry>, running: bool) {
    if let Some(state) = app.try_state::<TrayState>() {
        if let Ok(mut guard) = state.mobile_running.lock() {
            *guard = running;
        }
        let en = state
            .lang
            .lock()
            .map(|l| l.as_str() == "en")
            .unwrap_or(false);
        if let Ok(guard) = state.mobile_item.lock() {
            if let Some(item) = guard.as_ref() {
                let _ = item.set_text(format_mobile_menu_label(running, en));
            }
        }
    }
}

/// 差量同步系统托盘角标与右键菜单：三元组未变化时直接跳过，语言未变化时仅更新状态项与角标
pub fn update_tray_badge(app: &AppHandle<tauri::Wry>, open_today: usize, overdue: usize, lang: &str) {
    let en = lang == "en";
    let norm_lang = if en { "en" } else { "zh" };

    let mut lang_changed = true;
    if let Some(state) = app.try_state::<TrayState>() {
        if let Ok(mut last) = state.last_badge.lock() {
            if let Some((prev_open, prev_overdue, prev_lang)) = last.as_ref() {
                if *prev_open == open_today && *prev_overdue == overdue && prev_lang == norm_lang {
                    return;
                }
                lang_changed = prev_lang != norm_lang;
            }
            *last = Some((open_today, overdue, norm_lang.to_string()));
        }
    }

    let status_text = if en {
        if overdue > 0 {
            format!("Today: {open_today} · Overdue: {overdue}")
        } else {
            format!("Today: {open_today}")
        }
    } else if overdue > 0 {
        format!("今日待办：{open_today} · 逾期：{overdue}")
    } else {
        format!("今日待办：{open_today}")
    };

    if let Some(state) = app.try_state::<TrayState>() {
        if lang_changed {
            if let Ok(mut guard) = state.lang.lock() {
                *guard = norm_lang.to_string();
            }
            let open_label = if en { "Open Anchor" } else { "打开 Anchor 锚点" };
            let qc_label = if en {
                "Quick Capture (Note / Task)"
            } else {
                "快捷记录（灵感 / 待办）"
            };
            let sticky_label = if en { "New Sticky Note" } else { "新建桌面便签" };
            let screenshot_label = if en { "Area Screenshot" } else { "区域截图" };
            let clipboard_label = if en {
                "Clipboard History (Clothesline)"
            } else {
                "剪贴板历史（晾衣绳）"
            };
            let quit_label = if en { "Quit Anchor" } else { "退出 Anchor" };
            let mobile_running = state
                .mobile_running
                .lock()
                .map(|v| *v)
                .unwrap_or(false);
            let cb_paused = state.clipboard_paused.lock().map(|v| *v).unwrap_or(false);
            let pin_count = state.open_pin_count.lock().map(|v| *v).unwrap_or(0);

            if let Ok(guard) = state.open_item.lock() {
                if let Some(item) = guard.as_ref() {
                    let _ = item.set_text(open_label);
                }
            }
            if let Ok(guard) = state.quick_capture_item.lock() {
                if let Some(item) = guard.as_ref() {
                    let _ = item.set_text(qc_label);
                }
            }
            if let Ok(guard) = state.new_sticky_item.lock() {
                if let Some(item) = guard.as_ref() {
                    let _ = item.set_text(sticky_label);
                }
            }
            if let Ok(guard) = state.screenshot_item.lock() {
                if let Some(item) = guard.as_ref() {
                    let _ = item.set_text(screenshot_label);
                }
            }
            if let Ok(guard) = state.clipboard_item.lock() {
                if let Some(item) = guard.as_ref() {
                    let _ = item.set_text(clipboard_label);
                }
            }
            if let Ok(guard) = state.clipboard_pause_item.lock() {
                if let Some(item) = guard.as_ref() {
                    let _ = item.set_text(format_clipboard_pause_label(cb_paused, en));
                }
            }
            if let Ok(guard) = state.close_all_pins_item.lock() {
                if let Some(item) = guard.as_ref() {
                    let _ = item.set_text(format_close_pins_label(pin_count, en));
                    let _ = item.set_enabled(pin_count > 0);
                }
            }
            if let Ok(guard) = state.mobile_item.lock() {
                if let Some(item) = guard.as_ref() {
                    let _ = item.set_text(format_mobile_menu_label(mobile_running, en));
                }
            }
            if let Ok(guard) = state.quit_item.lock() {
                if let Some(item) = guard.as_ref() {
                    let _ = item.set_text(quit_label);
                }
            }
        }
        if let Ok(guard) = state.status_item.lock() {
            if let Some(item) = guard.as_ref() {
                let _ = item.set_text(&status_text);
            }
        }
    }

    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let prefix = if en { "Anchor" } else { "Anchor 锚点" };
        let tooltip = format!("{prefix} · {status_text}");
        let _ = tray.set_tooltip(Some(tooltip));

        #[cfg(target_os = "macos")]
        {
            if open_today > 0 {
                let _ = tray.set_title(Some(format!("{open_today}")));
            } else {
                let _ = tray.set_title(Option::<&str>::None);
            }
        }
    }
}
