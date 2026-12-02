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
use windows_sys::Win32::Foundation::{CloseHandle, HWND, LPARAM, LRESULT, POINT, WPARAM};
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
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetCursorPos, GetForegroundWindow,
    GetMessageW, GetWindowThreadProcessId, RegisterClassW, SetForegroundWindow, TranslateMessage,
    HWND_MESSAGE, MSG, WM_CLIPBOARDUPDATE, WNDCLASSW,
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

pub fn snapshot_frontmost_target() -> Option<isize> {
    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd.is_null() {
        return None;
    }
    Some(hwnd as isize)
}

pub fn reactivate_target(hwnd_raw: isize) {
    if hwnd_raw == 0 {
        return;
    }
    unsafe {
        let _ = SetForegroundWindow(hwnd_raw as HWND);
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

/// Converts a Windows CF_DIB (BITMAPINFOHEADER + 24/32bpp pixels) to lossless PNG.
fn dib_to_png(dib: &[u8]) -> Option<Vec<u8>> {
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
    let top_down = height_raw < 0;
    let extra_masks = if compression == 3 && header_size == 40 {
        12
    } else {
        0
    };
    let pixel_offset = header_size + extra_masks;
    let bytes_per_px = (bit_count / 8) as usize;
    let row_stride = ((w * bytes_per_px + 3) / 4) * 4;
    if dib.len() < pixel_offset + row_stride * h {
        return None;
    }
    let mut rgba = vec![0u8; w * h * 4];
    for row in 0..h {
        let src_row = if top_down { row } else { h - 1 - row };
        let src_base = pixel_offset + src_row * row_stride;
        for col in 0..w {
            let s = src_base + col * bytes_per_px;
            let d = (row * w + col) * 4;
            rgba[d] = dib[s + 2];
            rgba[d + 1] = dib[s + 1];
            rgba[d + 2] = dib[s];
            rgba[d + 3] = if bytes_per_px == 4 { dib[s + 3] } else { 255 };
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
        if OpenClipboard(ptr::null_mut()) == 0 {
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

fn alloc_global_copy(bytes: &[u8]) -> Result<*mut core::ffi::c_void, String> {
    unsafe {
        let handle = GlobalAlloc(GMEM_MOVEABLE, bytes.len());
        if handle.is_null() {
            return Err("GlobalAlloc failed".to_string());
        }
        let dst = GlobalLock(handle);
        if dst.is_null() {
            return Err("GlobalLock failed".to_string());
        }
        ptr::copy_nonoverlapping(bytes.as_ptr(), dst as *mut u8, bytes.len());
        GlobalUnlock(handle);
        Ok(handle)
    }
}

pub fn write_text_to_clipboard(text: &str) -> Result<(), String> {
    let wide = to_wide_null(text);
    let bytes: Vec<u8> = wide.iter().flat_map(|w| w.to_le_bytes()).collect();
    unsafe {
        if OpenClipboard(ptr::null_mut()) == 0 {
            return Err("无法打开 Windows 剪贴板".to_string());
        }
        EmptyClipboard();
        let res = match alloc_global_copy(&bytes) {
            Ok(h) => {
                if SetClipboardData(CF_UNICODETEXT, h).is_null() {
                    Err("写入 Windows 剪贴板文本失败".to_string())
                } else {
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
        if OpenClipboard(ptr::null_mut()) == 0 {
            return Err("无法打开 Windows 剪贴板".to_string());
        }
        EmptyClipboard();
        let mut wrote_any = false;
        if fmt_png != 0 {
            if let Ok(h) = alloc_global_copy(png_bytes) {
                if !SetClipboardData(fmt_png, h).is_null() {
                    wrote_any = true;
                }
            }
        }
        if let Some(dib_bytes) = dib {
            if let Ok(h) = alloc_global_copy(&dib_bytes) {
                if !SetClipboardData(CF_DIB, h).is_null() {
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

fn position_clothesline_on_cursor_monitor(win: &WebviewWindow) {
    let sf = win.scale_factor().unwrap_or(1.0).max(0.5);
    let height_px = (CLIPBOARD_WINDOW_HEIGHT * sf).round() as u32;
    unsafe {
        let mut pt = POINT { x: 0, y: 0 };
        if GetCursorPos(&mut pt) != 0 {
            let hmon = MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST);
            if !hmon.is_null() {
                let mut info: MONITORINFO = std::mem::zeroed();
                info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
                if GetMonitorInfoW(hmon, &mut info) != 0 {
                    let w = (info.rcWork.right - info.rcWork.left).max(400) as u32;
                    let h = height_px.min((info.rcWork.bottom - info.rcWork.top).max(200) as u32);
                    let _ = win.set_size(PhysicalSize::new(w, h));
                    let _ = win.set_position(PhysicalPosition::new(info.rcWork.left, info.rcWork.top));
                    return;
                }
            }
        }
    }
    if let Ok(Some(mon)) = win.primary_monitor() {
        let pos = mon.position();
        let size = mon.size();
        let _ = win.set_size(PhysicalSize::new(size.width, height_px.min(size.height)));
        let _ = win.set_position(PhysicalPosition::new(pos.x, pos.y));
    }
}

pub fn ensure_clothesline_window(app: &AppHandle) -> Result<WebviewWindow, String> {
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
    }
    Ok(())
}

pub fn is_clothesline_visible(app: &AppHandle) -> bool {
    app.get_webview_window(CLIPBOARD_WINDOW_LABEL)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}
