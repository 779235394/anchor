use crate::clipboard_monitor::{
    hide_clothesline_window, is_clothesline_visible, ClipboardRuntime,
};
use crate::permissions;
use chrono::Local;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;
use xcap::Monitor;

pub const SCREENSHOT_OVERLAY_LABEL: &str = "screenshot-overlay";
pub const SCREEN_PIN_LABEL_PREFIX: &str = "screenshot-pin-";
pub const MAX_SCREEN_PINS: usize = 10;
pub const MIN_PIN_OPACITY: f64 = 0.4;
pub const MAX_PIN_OPACITY: f64 = 1.0;

static SCREENSHOT_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DetectedWindowRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenshotMonitorSession {
    pub session_id: String,
    pub monitor_x: f64,
    pub monitor_y: f64,
    pub logical_width: f64,
    pub logical_height: f64,
    pub physical_width: u32,
    pub physical_height: u32,
    pub scale_factor: f64,
    #[serde(default)]
    pub initial_cursor_x: f64,
    #[serde(default)]
    pub initial_cursor_y: f64,
    #[serde(default)]
    pub window_rects: Vec<DetectedWindowRect>,
    #[serde(skip)]
    pub physical_x: i32,
    #[serde(skip)]
    pub physical_y: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogicalRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenPinMeta {
    pub pin_id: String,
    pub image_width: u32,
    pub image_height: u32,
    pub logical_width: f64,
    pub logical_height: f64,
    pub scale: f64,
    pub opacity: f64,
}

struct ActiveCapture {
    session: ScreenshotMonitorSession,
    frame_rgba: Vec<u8>,
    revealed: bool,
}

struct ActivePin {
    meta: ScreenPinMeta,
    file_path: PathBuf,
}

pub struct ScreenshotRuntime {
    pins_dir: PathBuf,
    active_capture: Mutex<Option<ActiveCapture>>,
    active_pins: Mutex<HashMap<String, ActivePin>>,
}

impl ScreenshotRuntime {
    pub fn new(pins_dir: PathBuf) -> Arc<Self> {
        // Pins are strictly ephemeral per session (ADR-024): wipe any leftover temp files on boot.
        let _ = fs::remove_dir_all(&pins_dir);
        let _ = fs::create_dir_all(&pins_dir);
        Arc::new(Self {
            pins_dir,
            active_capture: Mutex::new(None),
            active_pins: Mutex::new(HashMap::new()),
        })
    }

    pub fn get_session(&self) -> Option<ScreenshotMonitorSession> {
        self.active_capture
            .lock()
            .unwrap()
            .as_ref()
            .map(|c| c.session.clone())
    }

    pub fn read_frame_rgba(&self, session_id: &str) -> Result<Vec<u8>, String> {
        let guard = self.active_capture.lock().unwrap();
        let cap = guard
            .as_ref()
            .ok_or_else(|| "当前没有活动的截图会话".to_string())?;
        if cap.session.session_id != session_id {
            return Err("截图会话已过期".to_string());
        }
        Ok(cap.frame_rgba.clone())
    }

    /// Zero-encoding in-memory RGBA crop directly from the frozen capture frame.
    pub fn crop_capture_region(
        &self,
        session_id: &str,
        rect: &LogicalRect,
    ) -> Result<(Vec<u8>, u32, u32), String> {
        let guard = self.active_capture.lock().unwrap();
        let cap = guard
            .as_ref()
            .ok_or_else(|| "当前没有活动的截图会话".to_string())?;
        if cap.session.session_id != session_id {
            return Err("截图会话已过期".to_string());
        }
        crop_rgba_buffer(
            &cap.frame_rgba,
            cap.session.physical_width,
            cap.session.physical_height,
            cap.session.logical_width,
            cap.session.logical_height,
            rect,
        )
    }

    pub fn clear_capture(&self) {
        *self.active_capture.lock().unwrap() = None;
    }

    pub fn get_pin_meta(&self, pin_id: &str) -> Option<ScreenPinMeta> {
        self.active_pins
            .lock()
            .unwrap()
            .get(pin_id)
            .map(|p| p.meta.clone())
    }

    pub fn read_pin_bytes(&self, pin_id: &str) -> Result<Vec<u8>, String> {
        validate_pin_id(pin_id)?;
        let path = self
            .active_pins
            .lock()
            .unwrap()
            .get(pin_id)
            .map(|p| p.file_path.clone())
            .ok_or_else(|| "屏幕贴图不存在或已关闭".to_string())?;
        fs::read(&path).map_err(|e| format!("读取贴图原图失败：{e}"))
    }

    pub fn open_pin_count(&self) -> usize {
        self.active_pins.lock().unwrap().len()
    }

    pub fn on_app_exit(&self) {
        self.clear_capture();
        self.active_pins.lock().unwrap().clear();
        let _ = fs::remove_dir_all(&self.pins_dir);
    }
}

pub fn crop_rgba_buffer(
    frame_rgba: &[u8],
    phys_w: u32,
    phys_h: u32,
    logical_w: f64,
    logical_h: f64,
    rect: &LogicalRect,
) -> Result<(Vec<u8>, u32, u32), String> {
    if phys_w == 0 || phys_h == 0 || frame_rgba.len() < (phys_w as usize) * (phys_h as usize) * 4 {
        return Err("截图原始帧数据无效".to_string());
    }
    let sf_x = phys_w as f64 / logical_w.max(1.0);
    let sf_y = phys_h as f64 / logical_h.max(1.0);

    let sx = (rect.x * sf_x).round().clamp(0.0, (phys_w - 1) as f64) as u32;
    let sy = (rect.y * sf_y).round().clamp(0.0, (phys_h - 1) as f64) as u32;
    let sw = (rect.width * sf_x)
        .round()
        .clamp(1.0, (phys_w - sx) as f64) as u32;
    let sh = (rect.height * sf_y)
        .round()
        .clamp(1.0, (phys_h - sy) as f64) as u32;

    if sw < 2 || sh < 2 {
        return Err("选区过小，无法提取文字".to_string());
    }

    let stride = (phys_w as usize) * 4;
    let row_bytes = (sw as usize) * 4;
    let mut out = vec![0u8; (sw as usize) * (sh as usize) * 4];
    for row in 0..(sh as usize) {
        let src_start = ((sy as usize) + row) * stride + (sx as usize) * 4;
        let dst_start = row * row_bytes;
        out[dst_start..dst_start + row_bytes]
            .copy_from_slice(&frame_rgba[src_start..src_start + row_bytes]);
    }
    Ok((out, sw, sh))
}

pub fn pin_id_from_label(label: &str) -> Option<&str> {
    label.strip_prefix(SCREEN_PIN_LABEL_PREFIX)
}

pub fn validate_pin_id(id: &str) -> Result<(), String> {
    let trimmed = id.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return Err("无效的贴图 ID".to_string());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(format!("非法贴图 ID：{id}"));
    }
    Ok(())
}

fn next_id(prefix: &str) -> String {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let seq = SCREENSHOT_SEQ.fetch_add(1, Ordering::Relaxed) & 0xFFFF;
    format!("{prefix}_{ms:x}_{seq:x}")
}

pub fn clamp_pin_opacity(val: f64) -> f64 {
    if !val.is_finite() {
        return 1.0;
    }
    val.clamp(MIN_PIN_OPACITY, MAX_PIN_OPACITY)
}

pub fn clamp_pin_dimensions_to_screen(
    image_w: u32,
    image_h: u32,
    screen_w: f64,
    screen_h: f64,
    max_ratio: f64,
) -> (f64, f64) {
    let iw = (image_w.max(1)) as f64;
    let ih = (image_h.max(1)) as f64;
    let max_w = (screen_w * max_ratio).max(120.0);
    let max_h = (screen_h * max_ratio).max(120.0);
    let mut ratio = 1.0_f64.min(max_w / iw).min(max_h / ih);
    let long_edge = iw.max(ih) * ratio;
    if long_edge < 48.0 {
        ratio = 48.0 / iw.max(ih);
    }
    (
        (iw * ratio).round().max(1.0),
        (ih * ratio).round().max(1.0),
    )
}

/// Zero-dependency RFC 4648 base64 decoder for IPC PNG transfer.
#[allow(dead_code)]
pub fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity((input.len() * 3) / 4);
    let mut buf: u32 = 0;
    let mut bits: u32 = 0;

    for byte in input.bytes() {
        let val = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' | b'\r' | b'\n' | b' ' | b'\t' => continue,
            _ => return Err("Invalid base64 character in PNG payload".to_string()),
        };
        buf = (buf << 6) | (val as u32);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
        }
    }
    Ok(out)
}

pub fn clip_window_rect_to_monitor(
    win_x: f64,
    win_y: f64,
    win_w: f64,
    win_h: f64,
    mon_x: f64,
    mon_y: f64,
    mon_w: f64,
    mon_h: f64,
    title: Option<String>,
) -> Option<DetectedWindowRect> {
    if !win_w.is_finite() || !win_h.is_finite() || win_w < 28.0 || win_h < 28.0 {
        return None;
    }
    let left = (win_x - mon_x).clamp(0.0, mon_w);
    let top = (win_y - mon_y).clamp(0.0, mon_h);
    let right = (win_x + win_w - mon_x).clamp(0.0, mon_w);
    let bottom = (win_y + win_h - mon_y).clamp(0.0, mon_h);
    let width = (right - left).round();
    let height = (bottom - top).round();
    if width < 28.0 || height < 28.0 {
        return None;
    }
    Some(DetectedWindowRect {
        x: left.round(),
        y: top.round(),
        width,
        height,
        title: title.filter(|s| !s.trim().is_empty()),
    })
}

fn push_unique_window_rect(out: &mut Vec<DetectedWindowRect>, rect: DetectedWindowRect) {
    if out.len() >= 64 {
        return;
    }
    let duplicate = out.iter().any(|existing| {
        (existing.x - rect.x).abs() < 2.0
            && (existing.y - rect.y).abs() < 2.0
            && (existing.width - rect.width).abs() < 2.0
            && (existing.height - rect.height).abs() < 2.0
    });
    if !duplicate {
        out.push(rect);
    }
}

// ==================== PLATFORM CURSOR & PANEL HELPERS ====================

#[cfg(target_os = "macos")]
mod macos_capture {
    use super::{
        clamp_pin_opacity, clip_window_rect_to_monitor, push_unique_window_rect,
        DetectedWindowRect, SCREENSHOT_OVERLAY_LABEL,
    };
    use objc2_app_kit::{
        NSScreen, NSWindowAnimationBehavior, NSWindowCollectionBehavior, NSWindowStyleMask,
    };
    use objc2_foundation::NSString;
    use std::ffi::{c_char, c_void, CStr};
    use std::ptr;
    use tauri::{AppHandle, Manager, WebviewWindow};
    use tauri_nspanel::{tauri_panel, ManagerExt, PanelHandle, PanelLevel, WebviewWindowExt};

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct CgPoint {
        x: f64,
        y: f64,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct CgSize {
        width: f64,
        height: f64,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct CgRect {
        origin: CgPoint,
        size: CgSize,
    }

    const CG_WINDOW_LIST_ON_SCREEN_ONLY: u32 = 1 << 0;
    const CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS: u32 = 1 << 4;
    const CF_NUMBER_SINT32_TYPE: isize = 3;
    const CF_NUMBER_FLOAT64_TYPE: isize = 6;
    const CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventCreate(source: *const c_void) -> *mut c_void;
        fn CGEventGetLocation(event: *const c_void) -> CgPoint;
        fn CGWindowListCopyWindowInfo(option: u32, relative_to_window: u32) -> *const c_void;
        fn CGRectMakeWithDictionaryRepresentation(
            dict: *const c_void,
            rect: *mut CgRect,
        ) -> bool;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(cf: *const c_void);
        fn CFArrayGetCount(the_array: *const c_void) -> isize;
        fn CFArrayGetValueAtIndex(the_array: *const c_void, idx: isize) -> *const c_void;
        fn CFDictionaryGetValue(the_dict: *const c_void, key: *const c_void) -> *const c_void;
        fn CFNumberGetValue(
            number: *const c_void,
            the_type: isize,
            value_ptr: *mut c_void,
        ) -> bool;
        fn CFStringGetCString(
            the_string: *const c_void,
            buffer: *mut c_char,
            buffer_size: isize,
            encoding: u32,
        ) -> bool;
    }

    extern "C" {
        static _dispatch_main_q: c_void;
        fn dispatch_async_f(
            queue: *const c_void,
            context: *mut c_void,
            work: extern "C" fn(*mut c_void),
        );
    }

    /// 通过 macOS GCD 主队列（运行于 kCFRunLoopCommonModes）异步投递至主线程，
    /// 避免原生下拉菜单进入 NSEventTrackingRunLoopMode 时阻塞 Tauri run_on_main_thread 回调。
    pub fn dispatch_to_main_common_modes<F>(work: F)
    where
        F: FnOnce() + Send + 'static,
    {
        extern "C" fn trampoline(ctx: *mut c_void) {
            if ctx.is_null() {
                return;
            }
            let boxed = unsafe { Box::from_raw(ctx as *mut Box<dyn FnOnce() + Send>) };
            boxed();
        }
        let payload: Box<Box<dyn FnOnce() + Send>> = Box::new(Box::new(work));
        let raw_ctx = Box::into_raw(payload) as *mut c_void;
        unsafe {
            let main_q = (&raw const _dispatch_main_q) as *const c_void;
            dispatch_async_f(main_q, raw_ctx, trampoline);
        }
    }

    unsafe fn cf_dict_i32(dict: *const c_void, key: &NSString) -> Option<i32> {
        let key_ptr = (key as *const NSString).cast::<c_void>();
        let val = CFDictionaryGetValue(dict, key_ptr);
        if val.is_null() {
            return None;
        }
        let mut out: i32 = 0;
        if CFNumberGetValue(val, CF_NUMBER_SINT32_TYPE, (&mut out as *mut i32).cast()) {
            Some(out)
        } else {
            None
        }
    }

    unsafe fn cf_dict_f64(dict: *const c_void, key: &NSString) -> Option<f64> {
        let key_ptr = (key as *const NSString).cast::<c_void>();
        let val = CFDictionaryGetValue(dict, key_ptr);
        if val.is_null() {
            return None;
        }
        let mut out: f64 = 0.0;
        if CFNumberGetValue(val, CF_NUMBER_FLOAT64_TYPE, (&mut out as *mut f64).cast()) {
            Some(out)
        } else {
            None
        }
    }

    unsafe fn cf_dict_string(dict: *const c_void, key: &NSString) -> Option<String> {
        let key_ptr = (key as *const NSString).cast::<c_void>();
        let val = CFDictionaryGetValue(dict, key_ptr);
        if val.is_null() {
            return None;
        }
        let mut buf = [0u8; 256];
        if CFStringGetCString(
            val,
            buf.as_mut_ptr().cast::<c_char>(),
            buf.len() as isize,
            CF_STRING_ENCODING_UTF8,
        ) {
            let s = CStr::from_ptr(buf.as_ptr().cast::<c_char>())
                .to_string_lossy()
                .trim()
                .to_string();
            if s.is_empty() {
                None
            } else {
                Some(s)
            }
        } else {
            None
        }
    }

    /// Collects visible App windows on the active monitor in exact front-to-back Z-order (< 1ms).
    /// Zero extra permissions required beyond Screen Recording.
    pub fn collect_visible_window_rects(
        mon_x: f64,
        mon_y: f64,
        mon_w: f64,
        mon_h: f64,
    ) -> Vec<DetectedWindowRect> {
        let mut out = Vec::new();
        let my_pid = std::process::id() as i32;

        let k_layer = NSString::from_str("kCGWindowLayer");
        let k_alpha = NSString::from_str("kCGWindowAlpha");
        let k_sharing = NSString::from_str("kCGWindowSharingState");
        let k_bounds = NSString::from_str("kCGWindowBounds");
        let k_owner = NSString::from_str("kCGWindowOwnerName");
        let k_owner_pid = NSString::from_str("kCGWindowOwnerPID");
        let k_name = NSString::from_str("kCGWindowName");

        unsafe {
            let arr = CGWindowListCopyWindowInfo(
                CG_WINDOW_LIST_ON_SCREEN_ONLY | CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS,
                0,
            );
            if arr.is_null() {
                return out;
            }
            let count = CFArrayGetCount(arr);
            for i in 0..count {
                let dict = CFArrayGetValueAtIndex(arr, i);
                if dict.is_null() {
                    continue;
                }
                let layer = cf_dict_i32(dict, &k_layer).unwrap_or(-1);
                let owner_pid = cf_dict_i32(dict, &k_owner_pid).unwrap_or(-1);
                // Keep normal app windows (layer == 0) plus Anchor's own visible stickies/pins.
                let allowed_layer = layer == 0 || (owner_pid == my_pid && layer > 0 && layer < 100);
                if !allowed_layer {
                    continue;
                }
                if cf_dict_i32(dict, &k_sharing).unwrap_or(1) == 0 {
                    continue;
                }
                if cf_dict_f64(dict, &k_alpha).unwrap_or(1.0) <= 0.05 {
                    continue;
                }

                let owner_name = cf_dict_string(dict, &k_owner);
                if let Some(ref owner) = owner_name {
                    if matches!(
                        owner.as_str(),
                        "Window Server" | "Dock" | "Spotlight" | "Notification Center" | "Control Center"
                    ) {
                        continue;
                    }
                }
                if owner_pid == my_pid {
                    if let Some(win_name) = cf_dict_string(dict, &k_name) {
                        if win_name == "Anchor Screenshot" || win_name == "Anchor Clipboard" {
                            continue;
                        }
                    }
                }

                let bounds_key = ((&*k_bounds) as *const NSString).cast::<c_void>();
                let bounds_dict = CFDictionaryGetValue(dict, bounds_key);
                if bounds_dict.is_null() {
                    continue;
                }
                let mut cg_rect = CgRect::default();
                if !CGRectMakeWithDictionaryRepresentation(bounds_dict, &mut cg_rect) {
                    continue;
                }

                if let Some(clipped) = clip_window_rect_to_monitor(
                    cg_rect.origin.x,
                    cg_rect.origin.y,
                    cg_rect.size.width,
                    cg_rect.size.height,
                    mon_x,
                    mon_y,
                    mon_w,
                    mon_h,
                    owner_name,
                ) {
                    push_unique_window_rect(&mut out, clipped);
                }
            }
            CFRelease(arr);
        }

        out
    }

    tauri_panel! {
        panel!(ScreenshotOverlayPanel {
            config: {
                can_become_key_window: true,
                is_floating_panel: true
            }
        })
    }

    mod pin_panel_def {
        use tauri_nspanel::tauri_panel;
        tauri_panel! {
            panel!(ScreenPinPanel {
                config: {
                    can_become_key_window: true,
                    is_floating_panel: true
                }
            })
        }
    }
    use pin_panel_def::ScreenPinPanel;

    /// Returns the global CoreGraphics top-left cursor coordinates in logical points.
    pub fn cursor_cg_point() -> (i32, i32) {
        unsafe {
            let ev = CGEventCreate(ptr::null());
            if ev.is_null() {
                return (0, 0);
            }
            let pt = CGEventGetLocation(ev);
            CFRelease(ev);
            (pt.x.round() as i32, pt.y.round() as i32)
        }
    }

    fn primary_screen_height(mtm: MainThreadMarker) -> f64 {
        NSScreen::screens(mtm)
            .firstObject()
            .map(|s| s.frame().size.height)
            .unwrap_or(900.0)
    }

    /// Converts a CoreGraphics top-left logical rect `(x, y, w, h)` to AppKit bottom-left `NSRect`.
    fn cg_rect_to_appkit(mtm: MainThreadMarker, x: f64, y: f64, w: f64, h: f64) -> NSRect {
        let primary_h = primary_screen_height(mtm);
        let appkit_y = primary_h - y - h;
        NSRect::new(NSPoint::new(x, appkit_y), NSSize::new(w, h))
    }

    /// 构造跨全屏与 Split View 分屏 Space 的完整集合行为（补齐 macOS 13+ CanJoinAllApplications 位 1 << 18）
    fn fullscreen_panel_collection_behavior() -> NSWindowCollectionBehavior {
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenAuxiliary
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::IgnoresCycle
            | NSWindowCollectionBehavior::from_bits_retain(1 << 18)
    }

    fn apply_overlay_panel_style(panel: &PanelHandle<tauri::Wry>) {
        panel.set_floating_panel(true);
        panel.set_hides_on_deactivate(false);
        panel.set_works_when_modal(true);
        panel.set_released_when_closed(false);
        panel.set_transparent(true);
        panel.set_has_shadow(false);
        // Bug #6 fix: disable AppKit's default window-open scale/zoom animation so the frozen
        // 1:1 desktop screenshot snaps in instantaneously with zero zoom-in bounce!
        panel
            .as_panel()
            .setAnimationBehavior(NSWindowAnimationBehavior::None);
        panel.as_panel().setMovable(false);
        let _ = panel.add_style_mask(NSWindowStyleMask::NonactivatingPanel);
        // ScreenSaver level (1000) floats above menu bar, Dock, and native fullscreen Spaces
        // so the user can freely capture any region on the screen.
        panel.set_level(PanelLevel::ScreenSaver.value());
        panel.set_collection_behavior(fullscreen_panel_collection_behavior());
    }

    fn set_panel_frame_if_changed(panel: &PanelHandle<tauri::Wry>, rect: NSRect) {
        let cur = panel.as_panel().frame();
        let changed = (cur.origin.x - rect.origin.x).abs() > 0.5
            || (cur.origin.y - rect.origin.y).abs() > 0.5
            || (cur.size.width - rect.size.width).abs() > 0.5
            || (cur.size.height - rect.size.height).abs() > 0.5;
        if changed {
            panel.as_panel().setFrame_display(rect, true);
        }
    }

    /// 在主线程将隐藏的截图遮罩窗口转为跨全屏 NSPanel 并预对齐尺寸（若窗口正在销毁则直接跳过）
    pub fn prepare_overlay_hidden_on_main(
        app: &AppHandle,
        win: &WebviewWindow,
        x: f64,
        y: f64,
        w: f64,
        h: f64,
    ) {
        if crate::is_window_destroying(SCREENSHOT_OVERLAY_LABEL) {
            return;
        }
        let panel = match app.get_webview_panel(SCREENSHOT_OVERLAY_LABEL) {
            Ok(existing) => Some(existing),
            Err(_) => win.to_panel::<ScreenshotOverlayPanel>().ok(),
        };
        if let Some(panel) = panel {
            apply_overlay_panel_style(&panel);
            if let Some(mtm) = MainThreadMarker::new() {
                let rect = cg_rect_to_appkit(mtm, x, y, w, h);
                set_panel_frame_if_changed(&panel, rect);
            }
        }
    }

    /// 在主线程重刷截图遮罩 NSPanel 集合掩码并揭幕聚焦（若窗口正在销毁则直接跳过）
    pub fn reveal_overlay_on_main(
        app: &AppHandle,
        win: &WebviewWindow,
        x: f64,
        y: f64,
        w: f64,
        h: f64,
    ) {
        if crate::is_window_destroying(SCREENSHOT_OVERLAY_LABEL) {
            return;
        }
        let panel = match app.get_webview_panel(SCREENSHOT_OVERLAY_LABEL) {
            Ok(existing) => Some(existing),
            Err(_) => win.to_panel::<ScreenshotOverlayPanel>().ok(),
        };
        if let Some(panel) = panel {
            // F-046 根治：两阶段重刷 collectionBehavior（先剥离 Stationary 再重设完整掩码），
            // 强制 macOS WindowServer 重新将该 NSPanel 绑定至当前活跃原生全屏 / Split View Space。
            panel.set_collection_behavior(
                NSWindowCollectionBehavior::CanJoinAllSpaces
                    | NSWindowCollectionBehavior::FullScreenAuxiliary
                    | NSWindowCollectionBehavior::IgnoresCycle
                    | NSWindowCollectionBehavior::from_bits_retain(1 << 18),
            );
            apply_overlay_panel_style(&panel);
            if let Some(mtm) = MainThreadMarker::new() {
                let rect = cg_rect_to_appkit(mtm, x, y, w, h);
                set_panel_frame_if_changed(&panel, rect);
            }
            panel.order_front_regardless();
            panel.show_and_make_key();
        } else {
            let _ = win.show();
            let _ = win.set_focus();
        }
    }

    pub fn hide_overlay_on_main(app: &AppHandle) {
        if let Ok(panel) = app.get_webview_panel(SCREENSHOT_OVERLAY_LABEL) {
            panel
                .as_panel()
                .setAnimationBehavior(NSWindowAnimationBehavior::None);
            panel.hide();
        } else if let Some(win) = app.get_webview_window(SCREENSHOT_OVERLAY_LABEL) {
            let _ = win.hide();
        }
    }

    fn apply_pin_panel_style(panel: &PanelHandle<tauri::Wry>, opacity: f64) {
        panel.set_floating_panel(true);
        panel.set_hides_on_deactivate(false);
        panel.set_works_when_modal(true);
        panel.set_released_when_closed(false);
        panel.set_transparent(true);
        panel.set_has_shadow(true);
        panel.set_alpha_value(clamp_pin_opacity(opacity));
        panel
            .as_panel()
            .setAnimationBehavior(NSWindowAnimationBehavior::None);
        let _ = panel.add_style_mask(NSWindowStyleMask::NonactivatingPanel);
        panel.set_level(PanelLevel::Status.value());
        panel.set_collection_behavior(fullscreen_panel_collection_behavior());
    }

    /// 在主线程将屏幕贴图窗口转为跨全屏 NSPanel 并按锁定纵横比显示（若窗口正在销毁则直接跳过）
    pub fn show_pin_on_main(
        app: &AppHandle,
        win: &WebviewWindow,
        label: &str,
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        opacity: f64,
    ) {
        if crate::is_window_destroying(label) {
            return;
        }
        let panel = match app.get_webview_panel(label) {
            Ok(existing) => Some(existing),
            Err(_) => win.to_panel::<ScreenPinPanel>().ok(),
        };
        if let Some(panel) = panel {
            apply_pin_panel_style(&panel, opacity);
            let safe_w = w.max(1.0);
            let safe_h = h.max(1.0);
            // Bug #7 fix: natively lock NSWindow content aspect ratio + proportional min size
            // so edge/corner drag resizing ALWAYS scales the screenshot proportionally at 60fps!
            panel
                .as_panel()
                .setContentAspectRatio(NSSize::new(safe_w, safe_h));
            let long_edge = safe_w.max(safe_h);
            let short_edge = safe_w.min(safe_h);
            let min_scale = (64.0 / long_edge).max((24.0 / short_edge).min(1.0)).min(1.0);
            panel.as_panel().setContentMinSize(NSSize::new(
                (safe_w * min_scale).round().max(1.0),
                (safe_h * min_scale).round().max(1.0),
            ));
            if let Some(mtm) = MainThreadMarker::new() {
                let rect = cg_rect_to_appkit(mtm, x, y, safe_w, safe_h);
                panel.as_panel().setFrame_display(rect, true);
            }
            panel.show_and_make_key();
        } else {
            let _ = win.show();
            let _ = win.set_focus();
        }
    }

    pub fn update_pin_opacity_on_main(app: &AppHandle, label: &str, opacity: f64) {
        if let Ok(panel) = app.get_webview_panel(label) {
            panel.set_alpha_value(clamp_pin_opacity(opacity));
        }
    }

    /// 在主线程通过销毁门控安全还原 NSPanel 为原始 NSWindow 并触发异步销毁
    pub fn destroy_pin_panel_on_main(app: &AppHandle, label: &str) -> crate::MainDestroyStart {
        if crate::is_window_destroying(label) {
            return crate::MainDestroyStart::AlreadyDestroying;
        }
        let existing_panel = app.get_webview_panel(label).ok();
        if existing_panel.is_none() && app.get_webview_window(label).is_none() {
            return crate::MainDestroyStart::NotPresent;
        }
        if !crate::try_begin_window_destroy(label) {
            return crate::MainDestroyStart::AlreadyDestroying;
        }
        // Same safe NSPanel teardown pattern as StickyNotePanel (restore Tao NSWindow before destroy).
        let win_to_destroy = if let Some(panel) = existing_panel {
            panel.hide();
            let converted = panel.to_window();
            drop(panel);
            converted
        } else {
            app.get_webview_window(label)
        };
        if let Some(win) = win_to_destroy {
            let _ = win.hide();
            if win.destroy().is_ok() {
                return crate::MainDestroyStart::Initiated;
            }
        }
        crate::abort_window_destroy(label);
        crate::MainDestroyStart::NotPresent
    }
}

#[cfg(target_os = "windows")]
mod win_capture {
    use super::{clip_window_rect_to_monitor, push_unique_window_rect, DetectedWindowRect};
    use std::ffi::c_void;
    use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM, POINT, RECT};
    use windows_sys::Win32::Graphics::Dwm::{
        DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetClassNameW, GetWindowLongW, GetWindowRect, GetWindowTextW,
        GetWindowThreadProcessId, IsIconic, IsWindowVisible, GWL_EXSTYLE, WS_EX_TOOLWINDOW,
    };

    pub fn cursor_physical_point() -> (i32, i32) {
        unsafe {
            let mut pt = POINT { x: 0, y: 0 };
            if windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos(&mut pt) != 0 {
                return (pt.x, pt.y);
            }
        }
        (0, 0)
    }

    struct EnumWindowCtx {
        phys_x: i32,
        phys_y: i32,
        sf: f64,
        mon_w: f64,
        mon_h: f64,
        my_pid: u32,
        out: Vec<DetectedWindowRect>,
    }

    /// 读取 Win32 窗口类名为 UTF-8 字符串，用于过滤系统桌面外壳与虚拟层窗口
    unsafe fn read_window_class(hwnd: HWND) -> String {
        let mut buf = [0u16; 128];
        let len = GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        if len <= 0 {
            return String::new();
        }
        String::from_utf16_lossy(&buf[..len as usize])
    }

    /// 读取 Win32 窗口标题为 UTF-8 字符串
    unsafe fn read_window_title(hwnd: HWND) -> Option<String> {
        let mut buf = [0u16; 256];
        let len = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        if len <= 0 {
            return None;
        }
        let s = String::from_utf16_lossy(&buf[..len as usize])
            .trim()
            .to_string();
        if s.is_empty() {
            None
        } else {
            Some(s)
        }
    }

    /// Win32 `EnumWindows` 回调：按真实 Z-Order 过滤隐藏/Cloaked/外壳窗并获取去阴影 DWM 外框
    unsafe extern "system" fn enum_windows_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam as *mut EnumWindowCtx);
        if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
            return 1;
        }

        let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        if (ex_style & WS_EX_TOOLWINDOW) != 0 {
            return 1;
        }

        // 跳过 UWP 挂起窗、其他虚拟桌面窗等 DWM Cloaked 幽灵窗口
        let mut cloaked: u32 = 0;
        let hr_cloaked = DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED as u32,
            (&mut cloaked as *mut u32).cast::<c_void>(),
            std::mem::size_of::<u32>() as u32,
        );
        if hr_cloaked == 0 && cloaked != 0 {
            return 1;
        }

        let class_name = read_window_class(hwnd);
        if matches!(
            class_name.as_str(),
            "Progman"
                | "WorkerW"
                | "Shell_TrayWnd"
                | "Shell_SecondaryTrayWnd"
                | "Windows.UI.Core.CoreWindow"
                | "ApplicationFrameInputSinkWindow"
        ) {
            return 1;
        }

        let title = read_window_title(hwnd);
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == ctx.my_pid {
            if let Some(ref t) = title {
                if t == "Anchor Screenshot" || t == "Anchor Clipboard" {
                    return 1;
                }
            }
        }

        // 优先取 DWM 真实可见外框（消除 Windows 10/11 不可见透明阴影边框），失败再退回 GetWindowRect
        let mut rect = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        let hr_bounds = DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS as u32,
            (&mut rect as *mut RECT).cast::<c_void>(),
            std::mem::size_of::<RECT>() as u32,
        );
        if hr_bounds != 0 && GetWindowRect(hwnd, &mut rect) == 0 {
            return 1;
        }

        let ww = (rect.right - rect.left).max(0);
        let wh = (rect.bottom - rect.top).max(0);
        if ww < 28 || wh < 28 {
            return 1;
        }

        if let Some(clipped) = clip_window_rect_to_monitor(
            (rect.left - ctx.phys_x) as f64 / ctx.sf,
            (rect.top - ctx.phys_y) as f64 / ctx.sf,
            ww as f64 / ctx.sf,
            wh as f64 / ctx.sf,
            0.0,
            0.0,
            ctx.mon_w,
            ctx.mon_h,
            title,
        ) {
            push_unique_window_rect(&mut ctx.out, clipped);
        }
        1
    }

    /// 基于原生 Win32 `EnumWindows` 与 DWM 属性枚举当前屏可见窗口矩形（精准去阴影且排除幽灵窗）
    pub fn collect_visible_window_rects(
        phys_x: i32,
        phys_y: i32,
        scale_factor: f64,
        mon_w: f64,
        mon_h: f64,
    ) -> Vec<DetectedWindowRect> {
        let sf = if scale_factor.is_finite() && scale_factor > 0.25 {
            scale_factor
        } else {
            1.0
        };
        let mut ctx = EnumWindowCtx {
            phys_x,
            phys_y,
            sf,
            mon_w,
            mon_h,
            my_pid: std::process::id(),
            out: Vec::new(),
        };
        unsafe {
            let _ = EnumWindows(Some(enum_windows_proc), (&mut ctx as *mut EnumWindowCtx) as LPARAM);
        }
        ctx.out
    }
}

fn find_cursor_monitor() -> Result<Monitor, String> {
    #[cfg(target_os = "macos")]
    let (cx, cy) = macos_capture::cursor_cg_point();
    #[cfg(target_os = "windows")]
    let (cx, cy) = win_capture::cursor_physical_point();
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let (cx, cy) = (0, 0);

    if let Ok(mon) = Monitor::from_point(cx, cy) {
        return Ok(mon);
    }
    let all = Monitor::all().map_err(|e| format!("无法枚举显示器：{e}"))?;
    if let Some(primary) = all.iter().find(|m| m.is_primary().unwrap_or(false)) {
        return Ok(primary.clone());
    }
    all.into_iter()
        .next()
        .ok_or_else(|| "未检测到可用显示器".to_string())
}

fn monitor_geometry(mon: &Monitor, phys_w: u32, phys_h: u32) -> ScreenshotMonitorSession {
    let raw_sf = mon.scale_factor().unwrap_or(1.0) as f64;
    let sf = if raw_sf.is_finite() && raw_sf > 0.25 {
        raw_sf
    } else {
        1.0
    };
    let raw_x = mon.x().unwrap_or(0);
    let raw_y = mon.y().unwrap_or(0);
    let raw_w = mon.width().unwrap_or(phys_w);
    let raw_h = mon.height().unwrap_or(phys_h);

    #[cfg(target_os = "macos")]
    let (mon_x, mon_y, log_w, log_h, phys_x, phys_y) = {
        // On macOS, xcap::Monitor::x/y/width/height return CoreGraphics logical points.
        let lw = if raw_w > 0 { raw_w as f64 } else { phys_w as f64 / sf };
        let lh = if raw_h > 0 { raw_h as f64 } else { phys_h as f64 / sf };
        (
            raw_x as f64,
            raw_y as f64,
            lw,
            lh,
            (raw_x as f64 * sf).round() as i32,
            (raw_y as f64 * sf).round() as i32,
        )
    };

    #[cfg(not(target_os = "macos"))]
    let (mon_x, mon_y, log_w, log_h, phys_x, phys_y) = {
        // On Windows, xcap::Monitor::x/y/width/height return physical screen coordinates.
        let lw = (phys_w as f64 / sf).max(1.0);
        let lh = (phys_h as f64 / sf).max(1.0);
        (
            raw_x as f64 / sf,
            raw_y as f64 / sf,
            lw,
            lh,
            raw_x,
            raw_y,
        )
    };

    ScreenshotMonitorSession {
        session_id: next_id("shot"),
        monitor_x: mon_x,
        monitor_y: mon_y,
        logical_width: log_w,
        logical_height: log_h,
        physical_width: phys_w,
        physical_height: phys_h,
        scale_factor: sf,
        initial_cursor_x: -100.0,
        initial_cursor_y: -100.0,
        window_rects: Vec::new(),
        physical_x: phys_x,
        physical_y: phys_y,
    }
}

// ==================== SCREENSHOT OVERLAY FLOW ====================

/// 串行化截图遮罩窗口创建，避免延迟预热与截图热键并发建窗冲突
static SCREENSHOT_OVERLAY_WINDOW_LOCK: std::sync::OnceLock<std::sync::Mutex<()>> =
    std::sync::OnceLock::new();

/// 记录显示器拓扑变更发生时截图遮罩是否处于活跃状态（待会话收起后安全延迟重建，F-046）
#[cfg(target_os = "macos")]
static PENDING_OVERLAY_REBUILD_AFTER_HIDE: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// 当 macOS 显示器插拔 / 合盖切屏 / 唤醒稳定后，按事件驱动安全销毁闲置预热截图面板并等待 `WindowEvent::Destroyed` 后按开关重建（F-046）
#[cfg(target_os = "macos")]
pub fn rebuild_macos_overlay_on_screen_change_blocking(app: &AppHandle, should_reprewarm: bool) {
    let has_active_session = app
        .try_state::<Arc<ScreenshotRuntime>>()
        .and_then(|rt| rt.active_capture.lock().ok().map(|g| g.is_some()))
        .unwrap_or(false);
    if has_active_session {
        PENDING_OVERLAY_REBUILD_AFTER_HIDE.store(true, std::sync::atomic::Ordering::Release);
        crate::hotkey_diag::log_event("SCREEN_REBUILD_DEFERRED", "overlay=active_session");
        return;
    }

    let outcome = crate::destroy_idle_panel_and_wait_destroyed(
        app,
        SCREENSHOT_OVERLAY_LABEL,
        move |app_main| {
            use tauri_nspanel::ManagerExt;
            let active_now = app_main
                .try_state::<Arc<ScreenshotRuntime>>()
                .and_then(|rt| rt.active_capture.lock().ok().map(|g| g.is_some()))
                .unwrap_or(false);
            if active_now {
                PENDING_OVERLAY_REBUILD_AFTER_HIDE
                    .store(true, std::sync::atomic::Ordering::Release);
                crate::hotkey_diag::log_event("SCREEN_REBUILD_DEFERRED", "overlay=active_session");
                return crate::MainDestroyStart::SkippedActive;
            }
            let visible_now = if let Ok(panel) = app_main.get_webview_panel(SCREENSHOT_OVERLAY_LABEL)
            {
                panel.is_visible()
            } else if let Some(win) = app_main.get_webview_window(SCREENSHOT_OVERLAY_LABEL) {
                win.is_visible().unwrap_or(false)
            } else {
                false
            };
            if visible_now {
                PENDING_OVERLAY_REBUILD_AFTER_HIDE
                    .store(true, std::sync::atomic::Ordering::Release);
                crate::hotkey_diag::log_event("SCREEN_REBUILD_DEFERRED", "overlay=visible");
                return crate::MainDestroyStart::SkippedActive;
            }
            macos_capture::destroy_pin_panel_on_main(app_main, SCREENSHOT_OVERLAY_LABEL)
        },
    );

    if outcome == crate::IdlePanelDestroyOutcome::Destroyed {
        crate::hotkey_diag::log_event("SCREEN_REBUILD_DESTROYED", "window=screenshot-overlay");
    }

    let still_enabled = should_reprewarm
        && app
            .try_state::<crate::AppRuntime>()
            .and_then(|rt| rt.config.lock().ok().map(|c| c.screenshot_enabled))
            .unwrap_or(false);
    if still_enabled
        && matches!(
            outcome,
            crate::IdlePanelDestroyOutcome::Destroyed | crate::IdlePanelDestroyOutcome::NotPresent
        )
        && !crate::hotkey_diag::is_macos_sleeping_or_display_asleep()
    {
        let _ = ensure_screenshot_overlay_window(app);
    }
}

/// Pre-warms the hidden fullscreen screenshot overlay window on startup so triggering
/// screenshot later has zero WebView cold-start flicker or viewport-resize zoom jump.
pub fn ensure_screenshot_overlay_window(app: &AppHandle) -> Result<tauri::WebviewWindow, String> {
    let _create_guard = SCREENSHOT_OVERLAY_WINDOW_LOCK
        .get_or_init(|| std::sync::Mutex::new(()))
        .lock()
        .unwrap_or_else(|e| e.into_inner());

    if !crate::wait_until_window_not_destroying(SCREENSHOT_OVERLAY_LABEL, Duration::from_secs(5)) {
        return Err("截图遮罩窗口正在销毁，等待超时".to_string());
    }

    if let Some(existing) = app.get_webview_window(SCREENSHOT_OVERLAY_LABEL) {
        return Ok(existing);
    }
    let (init_x, init_y, init_w, init_h) = match find_cursor_monitor() {
        Ok(mon) => {
            let raw_w = mon.width().unwrap_or(1440);
            let raw_h = mon.height().unwrap_or(900);
            let geom = monitor_geometry(&mon, raw_w, raw_h);
            (geom.monitor_x, geom.monitor_y, geom.logical_width, geom.logical_height)
        }
        Err(_) => (0.0, 0.0, 1440.0, 900.0),
    };
    let win = WebviewWindowBuilder::new(
        app,
        SCREENSHOT_OVERLAY_LABEL,
        WebviewUrl::App("index.html#screenshot-overlay".into()),
    )
    .title("Anchor Screenshot")
    .inner_size(init_w.max(320.0), init_h.max(200.0))
    .resizable(false)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .visible_on_all_workspaces(true)
    .skip_taskbar(true)
    .visible(false)
    .build()
    .map_err(|e| format!("创建截图遮罩窗口失败：{e}"))?;

    #[cfg(target_os = "macos")]
    {
        let app_c = app.clone();
        let win_c = win.clone();
        let _ = app.run_on_main_thread(move || {
            macos_capture::prepare_overlay_hidden_on_main(
                &app_c, &win_c, init_x, init_y, init_w, init_h,
            );
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (init_x, init_y);
    }

    Ok(win)
}

/// Reveals the positioned screenshot overlay ONLY once the frontend canvas has decoded &
/// painted the fresh frozen screenshot frame (zero white/dark/stale-frame flash).
pub fn reveal_screenshot_overlay(app: &AppHandle, session_id: &str) -> Result<(), String> {
    let ss_rt = app
        .try_state::<Arc<ScreenshotRuntime>>()
        .ok_or_else(|| "ScreenshotRuntime not initialized".to_string())?;

    let session_opt = {
        let mut guard = ss_rt.active_capture.lock().unwrap();
        if let Some(cap) = guard.as_mut() {
            if cap.session.session_id == session_id && !cap.revealed {
                cap.revealed = true;
                Some(cap.session.clone())
            } else {
                None
            }
        } else {
            None
        }
    };

    let Some(session) = session_opt else {
        return Ok(());
    };
    let Some(win) = app.get_webview_window(SCREENSHOT_OVERLAY_LABEL) else {
        return Ok(());
    };

    #[cfg(target_os = "macos")]
    {
        let app_c = app.clone();
        let win_c = win.clone();
        let (x, y, w, h) = (
            session.monitor_x,
            session.monitor_y,
            session.logical_width,
            session.logical_height,
        );
        // 通过 GCD 主队列（kCFRunLoopCommonModes）立即揭幕，防止被原生菜单事件追踪循环阻塞
        macos_capture::dispatch_to_main_common_modes(move || {
            macos_capture::reveal_overlay_on_main(&app_c, &win_c, x, y, w, h);
        });
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = win.set_always_on_top(true);
        let _ = win.set_size(tauri::PhysicalSize::new(
            session.physical_width,
            session.physical_height,
        ));
        let _ = win.set_position(tauri::PhysicalPosition::new(
            session.physical_x,
            session.physical_y,
        ));
        let _ = win.show();
        let _ = win.set_focus();
    }

    Ok(())
}

pub fn start_screenshot_blocking(
    app: &AppHandle,
) -> Result<Option<ScreenshotMonitorSession>, String> {
    crate::hotkey_diag::log_event("ACTION_SS_START", "entered"); // [DEBUG-hk91]
    // 1. macOS Screen Recording TCC check -> directly invoke native OS prompt if ungranted!
    if !permissions::check_screen_recording_permission() {
        crate::hotkey_diag::log_event("ACTION_SS_NO_TCC", "screen_recording=false"); // [DEBUG-hk91]
        let _ = permissions::request_screen_recording_permission();
        let _ = app.emit_to(
            "main",
            "macos://permission-required",
            serde_json::json!({ "kind": "screen" }),
        );
        crate::tray::show_main_window(app);
        return Ok(None);
    }

    // 2. Per Q12: Hide open clipboard clothesline before freezing the screen,
    // while keeping desktop stickies and existing screen pins visible.
    if is_clothesline_visible(app) {
        let _ = hide_clothesline_window(app);
        std::thread::sleep(Duration::from_millis(50));
    }

    // 3. Locate active cursor monitor, capture raw RGBA frame, and snapshot visible Z-order window rects (< 2ms).
    let mon = find_cursor_monitor()?;
    let rgba = mon
        .capture_image()
        .map_err(|e| format!("截屏失败，请确认已授予屏幕录制权限：{e}"))?;
    let (phys_w, phys_h) = rgba.dimensions();
    let frame_rgba = rgba.into_raw();
    let mut session = monitor_geometry(&mon, phys_w, phys_h);

    #[cfg(target_os = "macos")]
    {
        let (cx, cy) = macos_capture::cursor_cg_point();
        session.initial_cursor_x = (cx as f64 - session.monitor_x).clamp(0.0, session.logical_width);
        session.initial_cursor_y = (cy as f64 - session.monitor_y).clamp(0.0, session.logical_height);
        session.window_rects = macos_capture::collect_visible_window_rects(
            session.monitor_x,
            session.monitor_y,
            session.logical_width,
            session.logical_height,
        );
    }

    #[cfg(target_os = "windows")]
    {
        let (cx, cy) = win_capture::cursor_physical_point();
        session.initial_cursor_x = ((cx - session.physical_x) as f64 / session.scale_factor)
            .clamp(0.0, session.logical_width);
        session.initial_cursor_y = ((cy - session.physical_y) as f64 / session.scale_factor)
            .clamp(0.0, session.logical_height);
        session.window_rects = win_capture::collect_visible_window_rects(
            session.physical_x,
            session.physical_y,
            session.scale_factor,
            session.logical_width,
            session.logical_height,
        );
    }

    let ss_rt = app
        .try_state::<Arc<ScreenshotRuntime>>()
        .ok_or_else(|| "ScreenshotRuntime not initialized".to_string())?;
    *ss_rt.active_capture.lock().unwrap() = Some(ActiveCapture {
        session: session.clone(),
        frame_rgba,
        revealed: false,
    });

    // 4. Synchronously position hidden pre-warmed overlay window to exact monitor bounds BEFORE
    // emitting `screenshot://ready` so WKWebView already matches the target screen's logical size.
    let win = ensure_screenshot_overlay_window(app)?;

    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = std::sync::mpsc::sync_channel::<()>(1);
        let app_c = app.clone();
        let win_c = win.clone();
        let (x, y, w, h) = (
            session.monitor_x,
            session.monitor_y,
            session.logical_width,
            session.logical_height,
        );
        macos_capture::dispatch_to_main_common_modes(move || {
            macos_capture::prepare_overlay_hidden_on_main(&app_c, &win_c, x, y, w, h);
            let _ = tx.send(());
        });
        let _ = rx.recv_timeout(Duration::from_millis(120));
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = win.set_size(tauri::PhysicalSize::new(
            session.physical_width,
            session.physical_height,
        ));
        let _ = win.set_position(tauri::PhysicalPosition::new(
            session.physical_x,
            session.physical_y,
        ));
    }

    // Emit ready event so frontend paints the frozen bitmap onto canvas and invokes `reveal_screenshot_overlay_cmd`.
    crate::hotkey_diag::log_event("ACTION_SS_READY", &format!("session={}", session.session_id)); // [DEBUG-hk91]
    let _ = app.emit_to(SCREENSHOT_OVERLAY_LABEL, "screenshot://ready", &session);

    // 兜底保护：若预热渲染进程仍在冷启动初始化阶段，确保最多 600ms 后自动揭幕显示截图遮罩
    let app_fallback = app.clone();
    let sid_fallback = session.session_id.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(600));
        let _ = reveal_screenshot_overlay(&app_fallback, &sid_fallback);
    });

    Ok(Some(session))
}

pub fn hide_screenshot_overlay(app: &AppHandle, clear_capture: bool) {
    if clear_capture {
        if let Some(ss_rt) = app.try_state::<Arc<ScreenshotRuntime>>() {
            ss_rt.clear_capture();
        }
    }
    #[cfg(target_os = "macos")]
    {
        let app_c = app.clone();
        macos_capture::dispatch_to_main_common_modes(move || {
            macos_capture::hide_overlay_on_main(&app_c);
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        if let Some(win) = app.get_webview_window(SCREENSHOT_OVERLAY_LABEL) {
            let _ = win.hide();
        }
    }
    if clear_capture {
        let _ = app.emit_to(SCREENSHOT_OVERLAY_LABEL, "screenshot://cleared", ());
        #[cfg(target_os = "macos")]
        if PENDING_OVERLAY_REBUILD_AFTER_HIDE.swap(false, std::sync::atomic::Ordering::AcqRel) {
            crate::schedule_macos_overlay_rebuild_after_hide(app);
        }
    }
}

/// 关闭区域截图功能开关时，在主线程二次核查开关仍关闭且遮罩不可见（且无进行中会话）后安全销毁，释放 WebView 内存
pub fn destroy_screenshot_overlay_window(
    app: &AppHandle,
    should_destroy: impl FnOnce(&AppHandle) -> bool + Send + 'static,
) {
    if app.get_webview_window(SCREENSHOT_OVERLAY_LABEL).is_none() {
        return;
    }
    let app_c = app.clone();
    let _ = app.run_on_main_thread(move || {
        if !should_destroy(&app_c) {
            return;
        }
        if let Some(ss_rt) = app_c.try_state::<Arc<ScreenshotRuntime>>() {
            if ss_rt.active_capture.lock().map(|g| g.is_some()).unwrap_or(false) {
                return;
            }
        }
        #[cfg(target_os = "macos")]
        {
            use tauri_nspanel::ManagerExt;
            if let Ok(panel) = app_c.get_webview_panel(SCREENSHOT_OVERLAY_LABEL) {
                if panel.is_visible() {
                    return;
                }
            } else if let Some(win) = app_c.get_webview_window(SCREENSHOT_OVERLAY_LABEL) {
                if win.is_visible().unwrap_or(false) {
                    return;
                }
            }
            let _ = macos_capture::destroy_pin_panel_on_main(&app_c, SCREENSHOT_OVERLAY_LABEL);
        }
        #[cfg(not(target_os = "macos"))]
        {
            if let Some(win) = app_c.get_webview_window(SCREENSHOT_OVERLAY_LABEL) {
                if win.is_visible().unwrap_or(false) {
                    return;
                }
                if crate::try_begin_window_destroy(SCREENSHOT_OVERLAY_LABEL) {
                    let _ = win.hide();
                    if win.destroy().is_err() {
                        crate::abort_window_destroy(SCREENSHOT_OVERLAY_LABEL);
                    }
                }
            }
        }
    });
}

pub fn complete_screenshot_copy(app: &AppHandle, png_bytes: &[u8]) -> Result<(), String> {
    let cb = app
        .try_state::<Arc<ClipboardRuntime>>()
        .ok_or_else(|| "ClipboardRuntime not initialized".to_string())?;
    cb.record_anchor_screenshot_image(app, png_bytes)?;
    hide_screenshot_overlay(app, true);
    Ok(())
}

pub fn copy_screenshot_color(app: &AppHandle, hex_color: &str) -> Result<(), String> {
    let cb = app
        .try_state::<Arc<ClipboardRuntime>>()
        .ok_or_else(|| "ClipboardRuntime not initialized".to_string())?;
    cb.record_anchor_screenshot_color(app, hex_color)?;
    hide_screenshot_overlay(app, true);
    Ok(())
}

/// 复制截图提取文字或译文至系统剪贴板与剪贴板历史，并立即隐藏关闭截图覆盖窗口。
pub fn copy_screenshot_text(app: &AppHandle, text: &str) -> Result<(), String> {
    let cb = app
        .try_state::<Arc<ClipboardRuntime>>()
        .ok_or_else(|| "ClipboardRuntime not initialized".to_string())?;
    cb.record_anchor_screenshot_text(app, text)?;
    hide_screenshot_overlay(app, true);
    Ok(())
}

pub fn save_screenshot_file_blocking(
    app: &AppHandle,
    png_bytes: &[u8],
) -> Result<Option<String>, String> {
    // Hide fullscreen overlay BEFORE opening OS save dialog so the dialog is never covered.
    hide_screenshot_overlay(app, true);
    let default_name = format!(
        "Anchor-Screenshot-{}.png",
        Local::now().format("%Y%m%d-%H%M%S")
    );
    let picked = app
        .dialog()
        .file()
        .set_file_name(&default_name)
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
    fs::write(&dest_path, png_bytes).map_err(|e| format!("保存截图失败：{e}"))?;
    Ok(Some(dest_path.to_string_lossy().to_string()))
}

// ==================== SCREEN PIN (CROSS-FULLSCREEN FLOATING IMAGE) ====================

#[allow(clippy::too_many_arguments)]
fn spawn_pin_window_blocking(
    app: &AppHandle,
    png_bytes: &[u8],
    image_width: u32,
    image_height: u32,
    target_x_logical: f64,
    target_y_logical: f64,
    logical_width: f64,
    logical_height: f64,
    phys_pos_and_size: Option<(i32, i32, u32, u32)>,
) -> Result<ScreenPinMeta, String> {
    let ss_rt = app
        .try_state::<Arc<ScreenshotRuntime>>()
        .ok_or_else(|| "ScreenshotRuntime not initialized".to_string())?;

    if ss_rt.open_pin_count() >= MAX_SCREEN_PINS {
        return Err(format!(
            "最多同时打开 {MAX_SCREEN_PINS} 张屏幕贴图，请先关闭旧贴图后再试"
        ));
    }

    let pin_id = next_id("pin");
    let label = format!("{SCREEN_PIN_LABEL_PREFIX}{pin_id}");
    let _ = fs::create_dir_all(&ss_rt.pins_dir);
    let file_path = ss_rt.pins_dir.join(format!("{pin_id}.png"));
    fs::write(&file_path, png_bytes).map_err(|e| format!("写入贴图缓存失败：{e}"))?;

    let w = logical_width.max(1.0);
    let h = logical_height.max(1.0);
    let meta = ScreenPinMeta {
        pin_id: pin_id.clone(),
        image_width: image_width.max(1),
        image_height: image_height.max(1),
        logical_width: w,
        logical_height: h,
        scale: 1.0,
        opacity: 1.0,
    };

    ss_rt.active_pins.lock().unwrap().insert(
        pin_id.clone(),
        ActivePin {
            meta: meta.clone(),
            file_path,
        },
    );

    let win = WebviewWindowBuilder::new(
        app,
        &label,
        WebviewUrl::App(format!("index.html#screenshot-pin/{pin_id}").into()),
    )
    .title("Anchor Screen Pin")
    .inner_size(w, h)
    .resizable(true)
    .decorations(false)
    .transparent(true)
    .shadow(true)
    .always_on_top(true)
    .visible_on_all_workspaces(true)
    .skip_taskbar(true)
    .visible(false)
    .build()
    .map_err(|e| {
        ss_rt.active_pins.lock().unwrap().remove(&pin_id);
        format!("创建屏幕贴图窗口失败：{e}")
    })?;

    #[cfg(target_os = "macos")]
    {
        let _ = phys_pos_and_size;
        let app_c = app.clone();
        let win_c = win.clone();
        let label_c = label.clone();
        let _ = app.run_on_main_thread(move || {
            macos_capture::show_pin_on_main(
                &app_c,
                &win_c,
                &label_c,
                target_x_logical,
                target_y_logical,
                w,
                h,
                1.0,
            );
        });
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = win.set_always_on_top(true);
        let _ = win.set_visible_on_all_workspaces(true);
        if let Some((px, py, pw, ph)) = phys_pos_and_size {
            let _ = win.set_size(tauri::PhysicalSize::new(pw.max(1), ph.max(1)));
            let _ = win.set_position(tauri::PhysicalPosition::new(px, py));
        } else {
            let _ = win.set_size(tauri::LogicalSize::new(w, h));
            let _ = win.set_position(tauri::LogicalPosition::new(target_x_logical, target_y_logical));
        }
        let _ = win.show();
        let _ = win.set_focus();
    }

    crate::tray::update_tray_pin_count(app, ss_rt.open_pin_count());
    Ok(meta)
}

/// Pins a freshly captured screenshot at its exact crop rect AND simultaneously copies it to
/// the system clipboard & clipboard history so the user can always re-pin it later!
pub fn pin_screenshot_blocking(
    app: &AppHandle,
    png_bytes: &[u8],
    width: u32,
    height: u32,
    rect: LogicalRect,
) -> Result<ScreenPinMeta, String> {
    let ss_rt = app
        .try_state::<Arc<ScreenshotRuntime>>()
        .ok_or_else(|| "ScreenshotRuntime not initialized".to_string())?;
    let session = ss_rt.get_session();

    // 1. Simultaneously write to OS clipboard & clipboard history (per user requirement!)
    if let Some(cb) = app.try_state::<Arc<ClipboardRuntime>>() {
        let _ = cb.record_anchor_screenshot_image(app, png_bytes);
    }

    // 2. Compute exact proportional screen coordinates matching the user's crop selection
    let aspect = (width.max(1) as f64) / (height.max(1) as f64);
    let mut pin_w = rect.width.max(1.0);
    let mut pin_h = (pin_w / aspect).max(1.0);
    let long_edge = pin_w.max(pin_h);
    if long_edge < 48.0 {
        let up = 48.0 / long_edge;
        pin_w = (pin_w * up).round();
        pin_h = (pin_h * up).round();
    }

    let (tx, ty, phys_opt) = if let Some(s) = session {
        let px = s.physical_x + (rect.x * s.scale_factor).round() as i32;
        let py = s.physical_y + (rect.y * s.scale_factor).round() as i32;
        let pw = (pin_w * s.scale_factor).round().max(1.0) as u32;
        let ph = (pin_h * s.scale_factor).round().max(1.0) as u32;
        (s.monitor_x + rect.x, s.monitor_y + rect.y, Some((px, py, pw, ph)))
    } else {
        (rect.x, rect.y, None)
    };

    let meta = spawn_pin_window_blocking(
        app,
        png_bytes,
        width,
        height,
        tx,
        ty,
        pin_w,
        pin_h,
        phys_opt,
    )?;

    hide_screenshot_overlay(app, true);
    Ok(meta)
}

/// Re-pins an existing image from Clipboard History onto the active cursor monitor,
/// centered and clamped to <= 70% of screen size, WITHOUT duplicating it in clipboard history.
pub fn pin_clipboard_image_blocking(app: &AppHandle, item_id: &str) -> Result<ScreenPinMeta, String> {
    let cb = app
        .try_state::<Arc<ClipboardRuntime>>()
        .ok_or_else(|| "ClipboardRuntime not initialized".to_string())?;
    let item = cb
        .get_item(item_id)
        .ok_or_else(|| "剪贴板图片条目不存在".to_string())?;
    if item.kind != "image" {
        return Err("仅图片类型的剪贴板卡片支持屏幕贴图".to_string());
    }
    let rel = item
        .image_rel_path
        .as_deref()
        .ok_or_else(|| "剪贴板原图路径缺失".to_string())?;
    let png_bytes = cb.read_asset_bytes(rel)?;
    let img_w = item.image_width.unwrap_or(640);
    let img_h = item.image_height.unwrap_or(480);

    let _ = hide_clothesline_window(app);

    // Determine active cursor screen logical dimensions
    let (mon_x, mon_y, screen_w, screen_h, sf, phys_x, phys_y) = match find_cursor_monitor() {
        Ok(mon) => {
            let dummy = monitor_geometry(
                &mon,
                mon.width().unwrap_or(1440),
                mon.height().unwrap_or(900),
            );
            (
                dummy.monitor_x,
                dummy.monitor_y,
                dummy.logical_width,
                dummy.logical_height,
                dummy.scale_factor,
                dummy.physical_x,
                dummy.physical_y,
            )
        }
        Err(_) => (0.0, 0.0, 1440.0, 900.0, 1.0, 0, 0),
    };

    // Convert physical image pixels into logical points while strictly preserving aspect ratio
    let natural_log_w = (img_w as f64 / sf).round().max(1.0) as u32;
    let natural_log_h = (img_h as f64 / sf).round().max(1.0) as u32;
    let (pin_w, pin_h) = clamp_pin_dimensions_to_screen(natural_log_w, natural_log_h, screen_w, screen_h, 0.7);
    let tx = mon_x + (screen_w - pin_w) / 2.0;
    let ty = mon_y + (screen_h - pin_h) / 2.0;
    let phys_opt = Some((
        phys_x + (((screen_w - pin_w) / 2.0) * sf).round() as i32,
        phys_y + (((screen_h - pin_h) / 2.0) * sf).round() as i32,
        (pin_w * sf).round() as u32,
        (pin_h * sf).round() as u32,
    ));

    spawn_pin_window_blocking(app, &png_bytes, img_w, img_h, tx, ty, pin_w, pin_h, phys_opt)
}

pub fn set_pin_opacity(app: &AppHandle, pin_id: &str, opacity: f64) -> Result<f64, String> {
    validate_pin_id(pin_id)?;
    let clamped = clamp_pin_opacity(opacity);
    if let Some(ss_rt) = app.try_state::<Arc<ScreenshotRuntime>>() {
        if let Some(entry) = ss_rt.active_pins.lock().unwrap().get_mut(pin_id) {
            entry.meta.opacity = clamped;
        }
    }
    let label = format!("{SCREEN_PIN_LABEL_PREFIX}{pin_id}");
    #[cfg(target_os = "macos")]
    {
        let app_c = app.clone();
        let _ = app.run_on_main_thread(move || {
            macos_capture::update_pin_opacity_on_main(&app_c, &label, clamped);
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = label;
    }
    Ok(clamped)
}

pub fn close_pin_window(app: &AppHandle, pin_id: &str) -> Result<(), String> {
    validate_pin_id(pin_id)?;
    let label = format!("{SCREEN_PIN_LABEL_PREFIX}{pin_id}");
    let remaining = if let Some(ss_rt) = app.try_state::<Arc<ScreenshotRuntime>>() {
        let removed = ss_rt.active_pins.lock().unwrap().remove(pin_id);
        if let Some(entry) = removed {
            let _ = fs::remove_file(entry.file_path);
        }
        ss_rt.open_pin_count()
    } else {
        0
    };

    #[cfg(target_os = "macos")]
    {
        let app_c = app.clone();
        let _ = app.run_on_main_thread(move || {
            let _ = macos_capture::destroy_pin_panel_on_main(&app_c, &label);
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        if let Some(win) = app.get_webview_window(&label) {
            let _ = win.hide();
            let _ = win.destroy();
        }
    }

    crate::tray::update_tray_pin_count(app, remaining);
    Ok(())
}

pub fn close_all_pin_windows(app: &AppHandle) {
    let ids: Vec<String> = app
        .try_state::<Arc<ScreenshotRuntime>>()
        .map(|rt| rt.active_pins.lock().unwrap().keys().cloned().collect())
        .unwrap_or_default();
    for id in ids {
        let _ = close_pin_window(app, &id);
    }
}

pub fn copy_pin_image(app: &AppHandle, pin_id: &str) -> Result<(), String> {
    let ss_rt = app
        .try_state::<Arc<ScreenshotRuntime>>()
        .ok_or_else(|| "ScreenshotRuntime not initialized".to_string())?;
    let bytes = ss_rt.read_pin_bytes(pin_id)?;
    let cb = app
        .try_state::<Arc<ClipboardRuntime>>()
        .ok_or_else(|| "ClipboardRuntime not initialized".to_string())?;
    cb.record_anchor_screenshot_image(app, &bytes)?;
    Ok(())
}

pub fn save_pin_image_blocking(app: &AppHandle, pin_id: &str) -> Result<Option<String>, String> {
    let ss_rt = app
        .try_state::<Arc<ScreenshotRuntime>>()
        .ok_or_else(|| "ScreenshotRuntime not initialized".to_string())?;
    let bytes = ss_rt.read_pin_bytes(pin_id)?;
    let default_name = format!("Anchor-Pin-{}.png", Local::now().format("%Y%m%d-%H%M%S"));
    let picked = app
        .dialog()
        .file()
        .set_file_name(&default_name)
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
    fs::write(&dest_path, &bytes).map_err(|e| format!("保存贴图失败：{e}"))?;
    Ok(Some(dest_path.to_string_lossy().to_string()))
}

const PIN_CTX_PREFIX: &str = "pin-ctx:";

/// 为屏幕贴图弹出系统级原生右键菜单（突破极小贴图窗口边界，避免自绘 DOM 菜单被裁切）
pub fn show_pin_context_menu(
    app: &AppHandle,
    pin_id: &str,
    opacity: f64,
    lang: &str,
) -> Result<(), String> {
    validate_pin_id(pin_id)?;
    let label = format!("{SCREEN_PIN_LABEL_PREFIX}{pin_id}");
    let win = app
        .get_webview_window(&label)
        .ok_or_else(|| "屏幕贴图窗口已关闭".to_string())?;
    let en = lang.eq_ignore_ascii_case("en");
    let open_count = app
        .try_state::<Arc<ScreenshotRuntime>>()
        .map(|rt| rt.open_pin_count())
        .unwrap_or(1);

    let mk_id = |action: &str| format!("{PIN_CTX_PREFIX}{pin_id}:{action}");
    let copy_item = MenuItem::with_id(
        app,
        mk_id("copy"),
        if en { "Copy Image" } else { "复制图片" },
        true,
        None::<&str>,
    )
    .map_err(|e| format!("构建贴图菜单失败：{e}"))?;
    let save_item = MenuItem::with_id(
        app,
        mk_id("save"),
        if en { "Save as PNG" } else { "另存为 PNG" },
        true,
        None::<&str>,
    )
    .map_err(|e| format!("构建贴图菜单失败：{e}"))?;
    let reset_item = MenuItem::with_id(
        app,
        mk_id("reset-scale"),
        if en { "Reset 1:1" } else { "复位 1:1 比例" },
        true,
        None::<&str>,
    )
    .map_err(|e| format!("构建贴图菜单失败：{e}"))?;

    let sep1 = PredefinedMenuItem::separator(app).map_err(|e| format!("构建贴图菜单失败：{e}"))?;
    let op_100 = CheckMenuItem::with_id(
        app,
        mk_id("opacity:1"),
        if en { "Opacity 100%" } else { "不透明度 100%" },
        true,
        (opacity - 1.0).abs() < 0.05,
        None::<&str>,
    )
    .map_err(|e| format!("构建贴图菜单失败：{e}"))?;
    let op_80 = CheckMenuItem::with_id(
        app,
        mk_id("opacity:0.8"),
        if en { "Opacity 80%" } else { "不透明度 80%" },
        true,
        (opacity - 0.8).abs() < 0.05,
        None::<&str>,
    )
    .map_err(|e| format!("构建贴图菜单失败：{e}"))?;
    let op_60 = CheckMenuItem::with_id(
        app,
        mk_id("opacity:0.6"),
        if en { "Opacity 60%" } else { "不透明度 60%" },
        true,
        (opacity - 0.6).abs() < 0.05,
        None::<&str>,
    )
    .map_err(|e| format!("构建贴图菜单失败：{e}"))?;
    let op_40 = CheckMenuItem::with_id(
        app,
        mk_id("opacity:0.4"),
        if en { "Opacity 40%" } else { "不透明度 40%" },
        true,
        (opacity - 0.4).abs() < 0.05,
        None::<&str>,
    )
    .map_err(|e| format!("构建贴图菜单失败：{e}"))?;

    let sep2 = PredefinedMenuItem::separator(app).map_err(|e| format!("构建贴图菜单失败：{e}"))?;
    let close_item = MenuItem::with_id(
        app,
        mk_id("close"),
        if en { "Close Pin" } else { "关闭贴图" },
        true,
        None::<&str>,
    )
    .map_err(|e| format!("构建贴图菜单失败：{e}"))?;
    let close_all_item = MenuItem::with_id(
        app,
        mk_id("close-all"),
        if en {
            format!("Close All Pins ({open_count})")
        } else {
            format!("关闭全部贴图（{open_count}）")
        },
        open_count > 1,
        None::<&str>,
    )
    .map_err(|e| format!("构建贴图菜单失败：{e}"))?;

    let menu = Menu::with_items(
        app,
        &[
            &copy_item,
            &save_item,
            &reset_item,
            &sep1,
            &op_100,
            &op_80,
            &op_60,
            &op_40,
            &sep2,
            &close_item,
            &close_all_item,
        ],
    )
    .map_err(|e| format!("构建贴图菜单失败：{e}"))?;

    win.popup_menu(&menu)
        .map_err(|e| format!("弹出原生贴图右键菜单失败：{e}"))?;
    Ok(())
}

/// 路由原生屏幕贴图右键菜单项点击事件到对应贴图窗口执行
pub fn handle_pin_context_menu_event(app: &AppHandle, menu_id: &str) -> bool {
    let Some(rest) = menu_id.strip_prefix(PIN_CTX_PREFIX) else {
        return false;
    };
    let Some((pin_id, action)) = rest.split_once(':') else {
        return false;
    };
    if validate_pin_id(pin_id).is_err() {
        return false;
    }
    if action == "close-all" {
        close_all_pin_windows(app);
        return true;
    }
    let label = format!("{SCREEN_PIN_LABEL_PREFIX}{pin_id}");
    let _ = app.emit_to(&label, "screenshot-pin://menu-action", action.to_string());
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_standard_base64_payloads() {
        assert_eq!(decode_base64("SGVsbG8sIEFuY2hvciE=").unwrap(), b"Hello, Anchor!");
        assert_eq!(decode_base64("YWJj").unwrap(), b"abc");
        assert!(decode_base64("!!!invalid!!!").is_err());
    }

    #[test]
    fn clamps_large_clipboard_pin_to_70_percent_while_preserving_small_images() {
        assert_eq!(
            clamp_pin_dimensions_to_screen(400, 300, 1440.0, 900.0, 0.7),
            (400.0, 300.0)
        );
        let (w, h) = clamp_pin_dimensions_to_screen(2880, 1800, 1440.0, 900.0, 0.7);
        assert!(w <= (1440.0_f64 * 0.7).round());
        assert!(h <= (900.0_f64 * 0.7).round());
        assert!((w / h - 1.6).abs() < 0.05);
    }

    #[test]
    fn validates_pin_ids_strictly() {
        assert!(validate_pin_id("pin_1234_abc").is_ok());
        assert!(validate_pin_id("../evil").is_err());
        assert!(validate_pin_id("").is_err());
    }

    #[test]
    fn reads_raw_rgba_frame_for_active_session_only() {
        let dir = tempfile::tempdir().unwrap();
        let rt = ScreenshotRuntime::new(dir.path().join("pins"));
        let sample_rgba = vec![10u8, 20, 30, 255, 40, 50, 60, 255];
        *rt.active_capture.lock().unwrap() = Some(ActiveCapture {
            session: ScreenshotMonitorSession {
                session_id: "shot_test_1".to_string(),
                monitor_x: 0.0,
                monitor_y: 0.0,
                logical_width: 2.0,
                logical_height: 1.0,
                physical_width: 2,
                physical_height: 1,
                scale_factor: 1.0,
                initial_cursor_x: 0.0,
                initial_cursor_y: 0.0,
                window_rects: Vec::new(),
                physical_x: 0,
                physical_y: 0,
            },
            frame_rgba: sample_rgba.clone(),
            revealed: false,
        });

        assert_eq!(rt.read_frame_rgba("shot_test_1").unwrap(), sample_rgba);
        assert!(rt.read_frame_rgba("shot_stale").is_err());
        rt.clear_capture();
        assert!(rt.read_frame_rgba("shot_test_1").is_err());
    }

    #[test]
    fn clips_and_dedupes_detected_window_rects_for_monitor() {
        // Window overlapping left/top edge of monitor (1440x900 at origin 0,0) gets clipped cleanly
        let clipped = clip_window_rect_to_monitor(
            -50.0,
            -20.0,
            600.0,
            400.0,
            0.0,
            0.0,
            1440.0,
            900.0,
            Some("Chrome".into()),
        )
        .unwrap();
        assert_eq!(clipped.x, 0.0);
        assert_eq!(clipped.y, 0.0);
        assert_eq!(clipped.width, 550.0);
        assert_eq!(clipped.height, 380.0);
        assert_eq!(clipped.title.as_deref(), Some("Chrome"));

        // Off-monitor window returns None
        assert!(
            clip_window_rect_to_monitor(2000.0, 100.0, 500.0, 400.0, 0.0, 0.0, 1440.0, 900.0, None)
                .is_none()
        );
        // Tiny tracking window (< 28px) returns None
        assert!(
            clip_window_rect_to_monitor(100.0, 100.0, 20.0, 20.0, 0.0, 0.0, 1440.0, 900.0, None)
                .is_none()
        );

        // Deduplicates near-identical rects while preserving Z-order
        let mut rects = Vec::new();
        push_unique_window_rect(&mut rects, clipped.clone());
        push_unique_window_rect(
            &mut rects,
            DetectedWindowRect {
                x: 0.5,
                y: 0.5,
                width: 550.0,
                height: 380.0,
                title: Some("Chrome Shadow".into()),
            },
        );
        assert_eq!(rects.len(), 1);
    }
}
