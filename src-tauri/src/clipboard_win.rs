#![cfg(target_os = "windows")]

use crate::clipboard_monitor::{ClipboardPayload, CLIPBOARD_WINDOW_HEIGHT, CLIPBOARD_WINDOW_LABEL};
use crate::clipboard_store::{encode_rgba_to_png, SourceAppMeta};
use std::ffi::OsString;
use std::os::windows::ffi::OsStringExt;
use std::path::Path;
use std::ptr;
use std::sync::atomic::{AtomicU32, Ordering};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};
use windows_sys::Win32::Foundation::{CloseHandle, GlobalFree, HWND, LPARAM, LRESULT, POINT, WPARAM};
use windows_sys::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
use windows_sys::Win32::System::DataExchange::{
    AddClipboardFormatListener, CloseClipboard, EmptyClipboard, GetClipboardData,
    GetClipboardSequenceNumber, IsClipboardFormatAvailable, OpenClipboard,
    RegisterClipboardFormatW, SetClipboardData,
};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE};
use windows_sys::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VK_CONTROL,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    AllowSetForegroundWindow, CreateWindowExW, DefWindowProcW, DispatchMessageW, GetCursorPos,
    GetForegroundWindow, GetMessageW, GetWindowThreadProcessId, RegisterClassW,
    SetForegroundWindow, TranslateMessage, HWND_MESSAGE, MSG, WM_CLIPBOARDUPDATE, WNDCLASSW,
};

const CF_DIB: u32 = 8;
const CF_UNICODETEXT: u32 = 13;
const CF_HDROP: u32 = 15;

static LAST_SEQ: AtomicU32 = AtomicU32::new(0);

thread_local! {
    static WIN_CLIPBOARD_CALLBACK: std::cell::RefCell<Option<Box<dyn Fn() + Send + Sync>>> =
        std::cell::RefCell::new(None);
}

fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn register_format(name: &str) -> u32 {
    let wide = to_wide_null(name);
    unsafe { RegisterClipboardFormatW(wide.as_ptr()) }
}

pub fn current_sequence_number() -> u32 {
    unsafe { GetClipboardSequenceNumber() }
}

/// 记录唤起前的前台外部窗口句柄；若当前前台为 Anchor 自身进程窗口则返回 `None` 避免误贴
pub fn snapshot_frontmost_target() -> Option<isize> {
    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd.is_null() {
        return None;
    }
    let mut pid: u32 = 0;
    unsafe {
        GetWindowThreadProcessId(hwnd, &mut pid);
    }
    if pid == 0 || pid == std::process::id() {
        return None;
    }
    Some(hwnd as isize)
}

/// 激活先前外部窗口前先调用 `AllowSetForegroundWindow` 移交前台权，防止触发 Windows 前台锁
pub fn reactivate_target(hwnd_raw: isize) {
    if hwnd_raw == 0 {
        return;
    }
    let hwnd = hwnd_raw as HWND;
    unsafe {
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        let allow_pid = if pid != 0 { pid } else { u32::MAX };
        let _ = AllowSetForegroundWindow(allow_pid);
        let _ = SetForegroundWindow(hwnd);
    }
}

pub fn simulate_paste_shortcut() -> Result<(), String> {
    let make_key = |vk: u16, key_up: bool| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: 0,
                dwFlags: if key_up { KEYEVENTF_KEYUP } else { 0 },
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    let inputs = [
        make_key(VK_CONTROL, false),
        make_key(0x56, false), // 'V'
        make_key(0x56, true),
        make_key(VK_CONTROL, true),
    ];
    let sent = unsafe {
        SendInput(
            inputs.len() as u32,
            inputs.as_ptr(),
            std::mem::size_of::<INPUT>() as i32,
        )
    };
    if sent == inputs.len() as u32 {
        Ok(())
    } else {
        Err("Windows SendInput Ctrl+V failed".to_string())
    }
}

fn capture_foreground_app_meta() -> SourceAppMeta {
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_null() {
            return SourceAppMeta::unknown();
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == 0 {
            return SourceAppMeta::unknown();
        }
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return SourceAppMeta::unknown();
        }
        let mut buf = vec![0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut len);
        let _ = CloseHandle(handle);
        if ok == 0 || len == 0 {
            return SourceAppMeta::unknown();
        }
        let os_str = OsString::from_wide(&buf[..len as usize]);
        let path_str = os_str.to_string_lossy().to_string();
        let exe_stem = Path::new(&path_str)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("Windows")
            .to_string();
        SourceAppMeta {
            app_id: exe_stem.to_ascii_lowercase(),
            app_name: exe_stem,
            icon_png: None,
            forced_color: None,
        }
    }
}

fn read_global_bytes(handle: *mut core::ffi::c_void) -> Option<Vec<u8>> {
    if handle.is_null() {
        return None;
    }
    unsafe {
        let size = GlobalSize(handle);
        if size == 0 {
            return None;
        }
        let ptr = GlobalLock(handle);
        if ptr.is_null() {
            return None;
        }
        let slice = std::slice::from_raw_parts(ptr as *const u8, size);
        let out = slice.to_vec();
        GlobalUnlock(handle);
        Some(out)
    }
}

/// 带退避重试的 `OpenClipboard`，容忍其他软件短暂占用系统剪贴板锁
fn open_clipboard_with_retry() -> bool {
    for attempt in 0..8 {
        if unsafe { OpenClipboard(ptr::null_mut()) } != 0 {
            return true;
        }
        if attempt < 7 {
            std::thread::sleep(std::time::Duration::from_millis(15));
        }
    }
    false
}

/// 封装 Windows `HGLOBAL` 内存守卫，确保在 `SetClipboardData` 接管前任何错误路径均自动 `GlobalFree` 防止泄漏
struct HGlobalGuard(*mut core::ffi::c_void);

impl HGlobalGuard {
    /// 移交所有权给系统剪贴板并解除自动释放
    fn disarm(mut self) -> *mut core::ffi::c_void {
        let ptr = self.0;
        self.0 = ptr::null_mut();
        ptr
    }

    fn as_ptr(&self) -> *mut core::ffi::c_void {
        self.0
    }
}

impl Drop for HGlobalGuard {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                let _ = GlobalFree(self.0);
            }
            self.0 = ptr::null_mut();
        }
    }
}

/// 按 `BI_BITFIELDS` 通道掩码将 32-bit 像素值解包到 0~255 单通道字节
fn extract_masked_channel(pixel: u32, mask: u32) -> u8 {
    if mask == 0 {
        return 0;
    }
    let shift = mask.trailing_zeros();
    let max_val = mask >> shift;
    if max_val == 0 {
        return 0;
    }
    let raw = (pixel & mask) >> shift;
    ((raw as u64 * 255 + (max_val as u64 / 2)) / max_val as u64).min(255) as u8
}

/// Converts a Windows CF_DIB (BITMAPINFOHEADER + 24/32bpp pixels, supporting BI_RGB & BI_BITFIELDS) to lossless PNG.
fn dib_to_png(dib: &[u8]) -> Option<Vec<u8>> {
    const MAX_DIM: usize = 16_384;
    const MAX_PIXELS: usize = 128_000_000;

    if dib.len() < 40 {
        return None;
    }
    let header_size = u32::from_le_bytes(dib[0..4].try_into().ok()?) as usize;
    if header_size < 40 || dib.len() < header_size {
        return None;
    }
    let width = i32::from_le_bytes(dib[4..8].try_into().ok()?);
    let height_raw = i32::from_le_bytes(dib[8..12].try_into().ok()?);
    let bit_count = u16::from_le_bytes(dib[14..16].try_into().ok()?);
    let compression = u32::from_le_bytes(dib[16..20].try_into().ok()?);
    if width <= 0 || height_raw == 0 || (bit_count != 32 && bit_count != 24) {
        return None;
    }
    if compression != 0 && compression != 3 {
        return None;
    }
    let w = width as usize;
    let h = height_raw.unsigned_abs() as usize;
    if w > MAX_DIM || h > MAX_DIM || w.checked_mul(h).map_or(true, |px| px > MAX_PIXELS) {
        return None;
    }
    let top_down = height_raw < 0;

    // 读取 BI_BITFIELDS（compression == 3）通道掩码；V3 40 字节头后紧跟 12 字节掩码、V4/V5 头内嵌掩码均位于偏移 40 处
    let (extra_masks, masks) = if compression == 3 && bit_count == 32 {
        const MASK_OFFSET: usize = 40;
        if dib.len() < MASK_OFFSET + 12 {
            return None;
        }
        let r_mask = u32::from_le_bytes(dib[MASK_OFFSET..MASK_OFFSET + 4].try_into().ok()?);
        let g_mask = u32::from_le_bytes(dib[MASK_OFFSET + 4..MASK_OFFSET + 8].try_into().ok()?);
        let b_mask = u32::from_le_bytes(dib[MASK_OFFSET + 8..MASK_OFFSET + 12].try_into().ok()?);
        let a_mask = if header_size >= 56 && dib.len() >= 56 {
            u32::from_le_bytes(dib[52..56].try_into().ok()?)
        } else {
            // 40 字节 BITMAPINFOHEADER 的 BI_BITFIELDS 仅包含 RGB 三通道掩码，剩余位为未定义填充字节而非 Alpha
            0
        };
        let extra = if header_size == 40 { 12 } else { 0 };
        (extra, Some((r_mask, g_mask, b_mask, a_mask)))
    } else {
        (0, None)
    };

    let pixel_offset = header_size.checked_add(extra_masks)?;
    let bytes_per_px = (bit_count / 8) as usize;
    let row_stride = w.checked_mul(bytes_per_px)?.checked_add(3)? / 4 * 4;
    let total_bytes = row_stride.checked_mul(h)?;
    if dib.len() < pixel_offset.checked_add(total_bytes)? {
        return None;
    }

    let rgba_len = w.checked_mul(h)?.checked_mul(4)?;
    let mut rgba = vec![0u8; rgba_len];
    for row in 0..h {
        let src_row = if top_down { row } else { h - 1 - row };
        let src_base = pixel_offset + src_row * row_stride;
        for col in 0..w {
            let s = src_base + col * bytes_per_px;
            let d = (row * w + col) * 4;
            if let Some((rm, gm, bm, am)) = masks {
                let px = u32::from_le_bytes([dib[s], dib[s + 1], dib[s + 2], dib[s + 3]]);
                rgba[d] = extract_masked_channel(px, rm);
                rgba[d + 1] = extract_masked_channel(px, gm);
                rgba[d + 2] = extract_masked_channel(px, bm);
                rgba[d + 3] = if am != 0 {
                    extract_masked_channel(px, am)
                } else {
                    255
                };
            } else {
                rgba[d] = dib[s + 2];
                rgba[d + 1] = dib[s + 1];
                rgba[d + 2] = dib[s];
                rgba[d + 3] = if bytes_per_px == 4 { dib[s + 3] } else { 255 };
            }
        }
    }
    // Fix all-zero alpha channel produced by many Win32 GDI captures.
    if bytes_per_px == 4 && rgba.chunks_exact(4).all(|px| px[3] == 0) {
        for px in rgba.chunks_exact_mut(4) {
            px[3] = 255;
        }
    }
    encode_rgba_to_png(&rgba, w as u32, h as u32).ok()
}

pub fn read_system_clipboard() -> ClipboardPayload {
    let fmt_exclude = register_format("ExcludeClipboardContentFromMonitorProcessing");
    let fmt_can_history = register_format("CanIncludeInClipboardHistory");
    let fmt_png = register_format("PNG");

    unsafe {
        if !open_clipboard_with_retry() {
            return ClipboardPayload::Empty;
        }

        // 1. Privacy check
        if fmt_exclude != 0 && IsClipboardFormatAvailable(fmt_exclude) != 0 {
            CloseClipboard();
            return ClipboardPayload::Skipped;
        }
        if fmt_can_history != 0 && IsClipboardFormatAvailable(fmt_can_history) != 0 {
            let h = GetClipboardData(fmt_can_history);
            if let Some(bytes) = read_global_bytes(h) {
                if bytes.len() >= 4 && u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) == 0
                {
                    CloseClipboard();
                    return ClipboardPayload::Skipped;
                }
            }
        }

        // 2. Explicit file-copy skip (CF_HDROP)
        if IsClipboardFormatAvailable(CF_HDROP) != 0 {
            CloseClipboard();
            return ClipboardPayload::Skipped;
        }

        let source = capture_foreground_app_meta();

        // 3. PNG or CF_DIB image
        if fmt_png != 0 && IsClipboardFormatAvailable(fmt_png) != 0 {
            let h = GetClipboardData(fmt_png);
            if let Some(bytes) = read_global_bytes(h) {
                CloseClipboard();
                if !bytes.is_empty() {
                    return ClipboardPayload::Image {
                        png_bytes: bytes,
                        source,
                    };
                }
                return ClipboardPayload::Empty;
            }
        }
        if IsClipboardFormatAvailable(CF_DIB) != 0 {
            let h = GetClipboardData(CF_DIB);
            if let Some(dib_bytes) = read_global_bytes(h) {
                CloseClipboard();
                if let Some(png_bytes) = dib_to_png(&dib_bytes) {
                    return ClipboardPayload::Image { png_bytes, source };
                }
                return ClipboardPayload::Empty;
            }
        }

        // 4. Plain Unicode text
        if IsClipboardFormatAvailable(CF_UNICODETEXT) != 0 {
            let h = GetClipboardData(CF_UNICODETEXT);
            if let Some(raw) = read_global_bytes(h) {
                CloseClipboard();
                let u16s: Vec<u16> = raw
                    .chunks_exact(2)
                    .map(|c| u16::from_le_bytes([c[0], c[1]]))
                    .take_while(|&ch| ch != 0)
                    .collect();
                let text = String::from_utf16_lossy(&u16s);
                if !text.trim().is_empty() {
                    return ClipboardPayload::Text { text, source };
                }
                return ClipboardPayload::Empty;
            }
        }

        CloseClipboard();
    }
    ClipboardPayload::Empty
}

/// 分配并拷贝字节至受 RAII 守卫保护的 `HGLOBAL` 缓冲区
fn alloc_global_copy(bytes: &[u8]) -> Result<HGlobalGuard, String> {
    unsafe {
        let handle = GlobalAlloc(GMEM_MOVEABLE, bytes.len());
        if handle.is_null() {
            return Err("GlobalAlloc failed".to_string());
        }
        let guard = HGlobalGuard(handle);
        let dst = GlobalLock(guard.as_ptr());
        if dst.is_null() {
            return Err("GlobalLock failed".to_string());
        }
        ptr::copy_nonoverlapping(bytes.as_ptr(), dst as *mut u8, bytes.len());
        GlobalUnlock(guard.as_ptr());
        Ok(guard)
    }
}

pub fn write_text_to_clipboard(text: &str) -> Result<(), String> {
    let wide = to_wide_null(text);
    let bytes: Vec<u8> = wide.iter().flat_map(|w| w.to_le_bytes()).collect();
    unsafe {
        if !open_clipboard_with_retry() {
            return Err("无法打开 Windows 剪贴板".to_string());
        }
        EmptyClipboard();
        let res = match alloc_global_copy(&bytes) {
            Ok(guard) => {
                if SetClipboardData(CF_UNICODETEXT, guard.as_ptr()).is_null() {
                    // `guard` 在作用域结束自动调用 `GlobalFree` 释放未接管内存
                    Err("写入 Windows 剪贴板文本失败".to_string())
                } else {
                    let _ = guard.disarm();
                    Ok(())
                }
            }
            Err(e) => Err(e),
        };
        CloseClipboard();
        res
    }
}

fn png_to_dib(png_bytes: &[u8]) -> Option<Vec<u8>> {
    let img = image::load_from_memory(png_bytes).ok()?.to_rgba8();
    let (w, h) = img.dimensions();
    let mut dib = Vec::with_capacity(40 + (w * h * 4) as usize);
    dib.extend_from_slice(&40u32.to_le_bytes()); // biSize
    dib.extend_from_slice(&(w as i32).to_le_bytes()); // biWidth
    dib.extend_from_slice(&(-(h as i32)).to_le_bytes()); // top-down biHeight
    dib.extend_from_slice(&1u16.to_le_bytes()); // biPlanes
    dib.extend_from_slice(&32u16.to_le_bytes()); // biBitCount
    dib.extend_from_slice(&0u32.to_le_bytes()); // BI_RGB
    dib.extend_from_slice(&((w * h * 4) as u32).to_le_bytes()); // biSizeImage
    dib.extend_from_slice(&0i32.to_le_bytes());
    dib.extend_from_slice(&0i32.to_le_bytes());
    dib.extend_from_slice(&0u32.to_le_bytes());
    dib.extend_from_slice(&0u32.to_le_bytes());
    for px in img.as_raw().chunks_exact(4) {
        dib.push(px[2]);
        dib.push(px[1]);
        dib.push(px[0]);
        dib.push(px[3]);
    }
    Some(dib)
}

pub fn write_png_to_clipboard(png_bytes: &[u8]) -> Result<(), String> {
    let fmt_png = register_format("PNG");
    let dib = png_to_dib(png_bytes);
    unsafe {
        if !open_clipboard_with_retry() {
            return Err("无法打开 Windows 剪贴板".to_string());
        }
        EmptyClipboard();
        let mut wrote_any = false;
        if fmt_png != 0 {
            if let Ok(guard) = alloc_global_copy(png_bytes) {
                if !SetClipboardData(fmt_png, guard.as_ptr()).is_null() {
                    let _ = guard.disarm();
                    wrote_any = true;
                }
            }
        }
        if let Some(dib_bytes) = dib {
            if let Ok(guard) = alloc_global_copy(&dib_bytes) {
                if !SetClipboardData(CF_DIB, guard.as_ptr()).is_null() {
                    let _ = guard.disarm();
                    wrote_any = true;
                }
            }
        }
        CloseClipboard();
        if wrote_any {
            Ok(())
        } else {
            Err("写入 Windows 剪贴板图片失败".to_string())
        }
    }
}

/// Spawns a dedicated Windows message-only window (`HWND_MESSAGE`) listening for
/// `WM_CLIPBOARDUPDATE` with zero idle CPU usage.
pub fn spawn_win_clipboard_listener(on_change: Box<dyn Fn() + Send + Sync + 'static>) {
    std::thread::spawn(move || {
        WIN_CLIPBOARD_CALLBACK.with(|slot| *slot.borrow_mut() = Some(on_change));

        unsafe extern "system" fn wnd_proc(
            hwnd: HWND,
            msg: u32,
            wparam: WPARAM,
            lparam: LPARAM,
        ) -> LRESULT {
            if msg == WM_CLIPBOARDUPDATE {
                let seq = current_sequence_number();
                if LAST_SEQ.swap(seq, Ordering::SeqCst) != seq {
                    WIN_CLIPBOARD_CALLBACK.with(|slot| {
                        if let Some(cb) = slot.borrow().as_ref() {
                            cb();
                        }
                    });
                }
                return 0;
            }
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }

        unsafe {
            LAST_SEQ.store(current_sequence_number(), Ordering::SeqCst);
            let hinst = GetModuleHandleW(ptr::null());
            let class_name = to_wide_null("AnchorClipboardListenerClass");
            let wc = WNDCLASSW {
                style: 0,
                lpfnWndProc: Some(wnd_proc),
                cbClsExtra: 0,
                cbWndExtra: 0,
                hInstance: hinst,
                hIcon: ptr::null_mut(),
                hCursor: ptr::null_mut(),
                hbrBackground: ptr::null_mut(),
                lpszMenuName: ptr::null(),
                lpszClassName: class_name.as_ptr(),
            };
            RegisterClassW(&wc);
            let hwnd = CreateWindowExW(
                0,
                class_name.as_ptr(),
                ptr::null(),
                0,
                0,
                0,
                0,
                0,
                HWND_MESSAGE,
                ptr::null_mut(),
                hinst,
                ptr::null(),
            );
            if hwnd.is_null() {
                return;
            }
            let _ = AddClipboardFormatListener(hwnd);
            let mut msg: MSG = std::mem::zeroed();
            while GetMessageW(&mut msg, ptr::null_mut(), 0, 0) > 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
    });
}

// ==================== TOP-OF-SCREEN CLOTHESLINE WINDOW (Windows) ====================

/// 根据光标所在物理坐标查找目标显示器对应的独立缩放比例，修复多屏异 DPI 下晾衣绳高度错位
fn scale_factor_for_point(win: &WebviewWindow, x: i32, y: i32) -> f64 {
    if let Ok(monitors) = win.available_monitors() {
        for m in monitors {
            let pos = m.position();
            let size = m.size();
            let right = pos.x.saturating_add(size.width as i32);
            let bottom = pos.y.saturating_add(size.height as i32);
            if x >= pos.x && x < right && y >= pos.y && y < bottom {
                let sf = m.scale_factor();
                if sf.is_finite() && sf > 0.25 {
                    return sf;
                }
            }
        }
    }
    win.scale_factor().unwrap_or(1.0).max(0.5)
}

fn position_clothesline_on_cursor_monitor(win: &WebviewWindow) {
    unsafe {
        let mut pt = POINT { x: 0, y: 0 };
        if GetCursorPos(&mut pt) != 0 {
            let hmon = MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST);
            if !hmon.is_null() {
                let mut info: MONITORINFO = std::mem::zeroed();
                info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
                if GetMonitorInfoW(hmon, &mut info) != 0 {
                    let target_sf = scale_factor_for_point(win, pt.x, pt.y);
                    let height_px = (CLIPBOARD_WINDOW_HEIGHT * target_sf).round() as u32;
                    let w = (info.rcWork.right - info.rcWork.left).max(400) as u32;
                    let h = height_px.min((info.rcWork.bottom - info.rcWork.top).max(200) as u32);
                    // 先定位到目标屏再设置尺寸，避免窗口跨异 DPI 屏时被系统按旧 DPI 二次缩放
                    let _ = win.set_position(PhysicalPosition::new(info.rcWork.left, info.rcWork.top));
                    let _ = win.set_size(PhysicalSize::new(w, h));
                    return;
                }
            }
        }
    }
    if let Ok(Some(mon)) = win.primary_monitor() {
        let sf = mon.scale_factor().max(0.5);
        let height_px = (CLIPBOARD_WINDOW_HEIGHT * sf).round() as u32;
        let pos = mon.position();
        let size = mon.size();
        let _ = win.set_position(PhysicalPosition::new(pos.x, pos.y));
        let _ = win.set_size(PhysicalSize::new(size.width, height_px.min(size.height)));
    }
}

/// 串行化非 macOS 平台晾衣绳窗口创建，防止延迟预热与全局热键并发建窗报错
static CLOTHESLINE_WINDOW_LOCK: std::sync::OnceLock<std::sync::Mutex<()>> =
    std::sync::OnceLock::new();

pub fn ensure_clothesline_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    let _create_guard = CLOTHESLINE_WINDOW_LOCK
        .get_or_init(|| std::sync::Mutex::new(()))
        .lock()
        .unwrap_or_else(|e| e.into_inner());

    if let Some(win) = app.get_webview_window(CLIPBOARD_WINDOW_LABEL) {
        return Ok(win);
    }

    WebviewWindowBuilder::new(
        app,
        CLIPBOARD_WINDOW_LABEL,
        WebviewUrl::App("index.html#clipboard-clothesline".into()),
    )
    .title("Anchor Clipboard")
    .inner_size(1280.0, CLIPBOARD_WINDOW_HEIGHT)
    .resizable(false)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .visible_on_all_workspaces(true)
    .skip_taskbar(true)
    .visible(false)
    .build()
    .map_err(|e| format!("Failed to create clipboard-clothesline window: {e}"))
}

pub fn toggle_clothesline_window(
    app: &AppHandle,
    paused: bool,
    on_before_show: impl FnOnce() + Send + 'static,
) -> Result<(), String> {
    let win = ensure_clothesline_window(app)?;
    if win.is_visible().unwrap_or(false) {
        let _ = win.hide();
        let _ = app.emit_to(CLIPBOARD_WINDOW_LABEL, "clipboard://hidden", ());
        return Ok(());
    }
    on_before_show();
    let _ = win.set_always_on_top(true);
    let _ = win.set_visible_on_all_workspaces(true);
    position_clothesline_on_cursor_monitor(&win);
    let _ = win.unminimize();
    let _ = win.show();
    let _ = win.set_always_on_top(true);
    let _ = win.set_focus();
    let _ = app.emit_to(
        CLIPBOARD_WINDOW_LABEL,
        "clipboard://shown",
        serde_json::json!({ "paused": paused }),
    );
    Ok(())
}

pub fn hide_clothesline_window(app: &AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(CLIPBOARD_WINDOW_LABEL) {
        let _ = win.hide();
        let _ = app.emit_to(CLIPBOARD_WINDOW_LABEL, "clipboard://hidden", ());
    }
    Ok(())
}

/// 关闭剪贴板功能开关时回到主事件循环，二次核查开关仍关闭且窗口隐藏后销毁闲置晾衣绳窗口，释放 WebView2 内存
pub fn destroy_clothesline_window(
    app: &AppHandle,
    should_destroy: impl FnOnce(&AppHandle) -> bool + Send + 'static,
) {
    if app.get_webview_window(CLIPBOARD_WINDOW_LABEL).is_none() {
        return;
    }
    let app_c = app.clone();
    let _ = app.run_on_main_thread(move || {
        if !should_destroy(&app_c) {
            return;
        }
        if let Some(win) = app_c.get_webview_window(CLIPBOARD_WINDOW_LABEL) {
            if win.is_visible().unwrap_or(false) {
                return;
            }
            let _ = app_c.emit_to(CLIPBOARD_WINDOW_LABEL, "clipboard://hidden", ());
            let _ = win.hide();
            let _ = win.destroy();
        }
    });
}

pub fn is_clothesline_visible(app: &AppHandle) -> bool {
    app.get_webview_window(CLIPBOARD_WINDOW_LABEL)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}
