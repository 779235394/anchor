use crate::storage::{atomic_write_text, ensure_daily_snapshot, SelfWriteTracker};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
#[cfg(not(target_os = "windows"))]
use tauri::LogicalPosition;
#[cfg(target_os = "windows")]
use tauri::PhysicalPosition;
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

static STICKY_ID_SEQ: AtomicU64 = AtomicU64::new(1);

pub const STICKY_LABEL_PREFIX: &str = "sticky-";
pub const DEFAULT_STICKY_WIDTH: f64 = 300.0;
pub const DEFAULT_STICKY_HEIGHT: f64 = 320.0;
pub const MIN_STICKY_WIDTH: f64 = 220.0;
pub const MIN_STICKY_HEIGHT: f64 = 180.0;
pub const MIN_STICKY_OPACITY: f64 = 0.65;
pub const MAX_STICKY_OPACITY: f64 = 1.0;

fn default_width() -> f64 {
    DEFAULT_STICKY_WIDTH
}

fn default_height() -> f64 {
    DEFAULT_STICKY_HEIGHT
}

fn default_opacity() -> f64 {
    1.0
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StickyBounds {
    pub x: Option<f64>,
    pub y: Option<f64>,
    #[serde(default = "default_width")]
    pub width: f64,
    #[serde(default = "default_height")]
    pub height: f64,
    #[serde(default = "default_opacity")]
    pub opacity: f64,
}

impl Default for StickyBounds {
    fn default() -> Self {
        Self {
            x: None,
            y: None,
            width: DEFAULT_STICKY_WIDTH,
            height: DEFAULT_STICKY_HEIGHT,
            opacity: 1.0,
        }
    }
}

const STICKY_BOUNDS_DEBOUNCE_MS: u64 = 400;

pub struct StickyState {
    bounds_path: PathBuf,
    bounds: Arc<Mutex<HashMap<String, StickyBounds>>>,
    bounds_seq: Arc<AtomicU64>,
    bounds_dirty: Arc<AtomicBool>,
    bounds_flush_lock: Arc<Mutex<()>>,
    open_ids: Mutex<HashSet<String>>,
    /// 与 `AppRuntime.shard_lock` 共享同一进程级分片写锁，消除便签与主窗/本地 MCP 并发写盘隔离
    pub shard_lock: Arc<Mutex<()>>,
}

impl StickyState {
    /// 初始化桌面便签状态，复用进程级统一分片写锁
    pub fn new(config_dir: &Path, shard_lock: Arc<Mutex<()>>) -> Self {
        let bounds_path = config_dir.join("sticky-bounds.json");
        let loaded = load_bounds_map(&bounds_path);
        Self {
            bounds_path,
            bounds: Arc::new(Mutex::new(loaded)),
            bounds_seq: Arc::new(AtomicU64::new(0)),
            bounds_dirty: Arc::new(AtomicBool::new(false)),
            bounds_flush_lock: Arc::new(Mutex::new(())),
            open_ids: Mutex::new(HashSet::new()),
            shard_lock,
        }
    }

    pub fn get_bounds(&self, sticky_id: &str) -> StickyBounds {
        self.bounds
            .lock()
            .ok()
            .and_then(|map| map.get(sticky_id).cloned())
            .unwrap_or_default()
    }

    /// 立即更新并同步落盘便签几何/透明度配置（用于开窗定位、透明度设置等低频显式操作）
    pub fn update_bounds(&self, sticky_id: &str, update_fn: impl FnOnce(&mut StickyBounds)) -> StickyBounds {
        let _flush_guard = self.bounds_flush_lock.lock().unwrap_or_else(|e| e.into_inner());
        let (cloned, snapshot) = {
            let mut map = self.bounds.lock().unwrap();
            let entry = map.entry(sticky_id.to_string()).or_default();
            update_fn(entry);
            entry.width = entry.width.max(MIN_STICKY_WIDTH);
            entry.height = entry.height.max(MIN_STICKY_HEIGHT);
            entry.opacity = clamp_opacity(entry.opacity);
            // 持内存锁期间同步推进序号并清除脏标记，防止并发防抖拖动坐标被旧状态覆盖丢写
            self.bounds_seq.fetch_add(1, Ordering::SeqCst);
            self.bounds_dirty.store(false, Ordering::SeqCst);
            (entry.clone(), map.clone())
        };
        if save_bounds_map(&self.bounds_path, &snapshot).is_err() {
            self.bounds_dirty.store(true, Ordering::SeqCst);
        }
        cloned
    }

    /// 高频拖拽/缩放专用：仅更新内存几何并预约 400ms 尾缘防抖异步落盘，避免主事件循环被同步写盘阻塞
    pub fn update_bounds_debounced(
        &self,
        sticky_id: &str,
        update_fn: impl FnOnce(&mut StickyBounds),
    ) -> StickyBounds {
        let (cloned, seq) = {
            let mut map = self.bounds.lock().unwrap();
            let entry = map.entry(sticky_id.to_string()).or_default();
            update_fn(entry);
            entry.width = entry.width.max(MIN_STICKY_WIDTH);
            entry.height = entry.height.max(MIN_STICKY_HEIGHT);
            entry.opacity = clamp_opacity(entry.opacity);
            // 持内存锁期间原子置脏并递增序号，与同步落盘保持严格全序
            self.bounds_dirty.store(true, Ordering::SeqCst);
            let next_seq = self.bounds_seq.fetch_add(1, Ordering::SeqCst) + 1;
            (entry.clone(), next_seq)
        };

        let path = self.bounds_path.clone();
        let bounds = self.bounds.clone();
        let bounds_seq = self.bounds_seq.clone();
        let bounds_dirty = self.bounds_dirty.clone();
        let flush_lock = self.bounds_flush_lock.clone();

        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(STICKY_BOUNDS_DEBOUNCE_MS)).await;
            if bounds_seq.load(Ordering::SeqCst) != seq || !bounds_dirty.load(Ordering::SeqCst) {
                return;
            }
            let _ = tauri::async_runtime::spawn_blocking(move || {
                flush_bounds_inner(&path, &bounds, &bounds_dirty, &flush_lock);
            })
            .await;
        });

        cloned
    }

    /// 立即同步将内存中未落盘的便签几何刷入 `sticky-bounds.json`（用于关窗或退出前同步刷盘）
    pub fn flush_bounds_now(&self) {
        flush_bounds_inner(
            &self.bounds_path,
            &self.bounds,
            &self.bounds_dirty,
            &self.bounds_flush_lock,
        );
    }

    /// 删除指定便签的几何记录并同步落盘（用于空便签自动清理场景）
    pub fn remove_bounds(&self, sticky_id: &str) {
        let _flush_guard = self.bounds_flush_lock.lock().unwrap_or_else(|e| e.into_inner());
        let snapshot = if let Ok(mut map) = self.bounds.lock() {
            if map.remove(sticky_id).is_some() {
                self.bounds_seq.fetch_add(1, Ordering::SeqCst);
                self.bounds_dirty.store(false, Ordering::SeqCst);
                Some(map.clone())
            } else {
                None
            }
        } else {
            None
        };
        if let Some(snap) = snapshot {
            if save_bounds_map(&self.bounds_path, &snap).is_err() {
                self.bounds_dirty.store(true, Ordering::SeqCst);
            }
        }
    }

    pub fn mark_open(&self, sticky_id: &str) -> Vec<String> {
        let mut set = self.open_ids.lock().unwrap();
        set.insert(sticky_id.to_string());
        let mut list: Vec<String> = set.iter().cloned().collect();
        list.sort();
        list
    }

    pub fn mark_closed(&self, sticky_id: &str) -> Vec<String> {
        let mut set = self.open_ids.lock().unwrap();
        set.remove(sticky_id);
        let mut list: Vec<String> = set.iter().cloned().collect();
        list.sort();
        list
    }

    pub fn list_open(&self) -> Vec<String> {
        let set = self.open_ids.lock().unwrap();
        let mut list: Vec<String> = set.iter().cloned().collect();
        list.sort();
        list
    }

    pub fn is_open(&self, sticky_id: &str) -> bool {
        self.open_ids
            .lock()
            .map(|set| set.contains(sticky_id))
            .unwrap_or(false)
    }
}

/// 持序列化刷盘锁将便签几何快照原子写入磁盘，在内存锁内原子清脏，写失败时恢复脏标等待下次刷盘
fn flush_bounds_inner(
    path: &Path,
    bounds: &Mutex<HashMap<String, StickyBounds>>,
    bounds_dirty: &AtomicBool,
    flush_lock: &Mutex<()>,
) {
    let _guard = flush_lock.lock().unwrap_or_else(|e| e.into_inner());
    let snapshot = {
        let map = bounds.lock().unwrap();
        if !bounds_dirty.swap(false, Ordering::SeqCst) {
            return;
        }
        map.clone()
    };
    if save_bounds_map(path, &snapshot).is_err() {
        bounds_dirty.store(true, Ordering::SeqCst);
    }
}

pub fn clamp_opacity(val: f64) -> f64 {
    if !val.is_finite() {
        return 1.0;
    }
    val.clamp(MIN_STICKY_OPACITY, MAX_STICKY_OPACITY)
}

pub fn validate_sticky_id(id: &str) -> Result<(), String> {
    let trimmed = id.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return Err("Invalid sticky id length".to_string());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(format!("Unsafe sticky id: {id}"));
    }
    Ok(())
}

pub fn sticky_label(id: &str) -> Result<String, String> {
    validate_sticky_id(id)?;
    Ok(format!("{STICKY_LABEL_PREFIX}{}", id.trim()))
}

pub fn sticky_id_from_label(label: &str) -> Option<&str> {
    label.strip_prefix(STICKY_LABEL_PREFIX)
}

pub fn load_bounds_map(path: &Path) -> HashMap<String, StickyBounds> {
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<HashMap<String, StickyBounds>>(&raw).ok())
        .unwrap_or_default()
}

pub fn save_bounds_map(path: &Path, map: &HashMap<String, StickyBounds>) -> Result<(), String> {
    let pretty = serde_json::to_string_pretty(map)
        .map_err(|e| format!("Failed to serialize sticky bounds: {e}"))?;
    atomic_write_text(path, &(pretty + "\n"))
}

/// Clamps sticky window geometry into at least one visible screen rectangle.
/// Each screen rect is `(x, y, width, height)` in logical pixels (top-left origin).
pub fn clamp_bounds_to_screens(
    bounds: &StickyBounds,
    screens: &[(f64, f64, f64, f64)],
    cascade_index: usize,
) -> (f64, f64, f64, f64) {
    let fallback = (0.0, 0.0, 1440.0, 900.0);
    let primary = screens.first().copied().unwrap_or(fallback);

    let max_w = (primary.2 * 0.9).max(MIN_STICKY_WIDTH);
    let max_h = (primary.3 * 0.9).max(MIN_STICKY_HEIGHT);
    let w = if bounds.width.is_finite() {
        bounds.width.clamp(MIN_STICKY_WIDTH, max_w)
    } else {
        DEFAULT_STICKY_WIDTH
    };
    let h = if bounds.height.is_finite() {
        bounds.height.clamp(MIN_STICKY_HEIGHT, max_h)
    } else {
        DEFAULT_STICKY_HEIGHT
    };

    if let (Some(x), Some(y)) = (bounds.x, bounds.y) {
        if x.is_finite() && y.is_finite() {
            // Check whether at least 60x34 of the top header is visible on any screen.
            let visible_on_any = screens.iter().any(|&(sx, sy, sw, sh)| {
                let overlap_x = (x + w).min(sx + sw) - x.max(sx);
                let overlap_y = (y + 40.0).min(sy + sh) - y.max(sy);
                overlap_x >= 60.0 && overlap_y >= 24.0
            });
            if visible_on_any || screens.is_empty() {
                return (x, y, w, h);
            }
        }
    }

    // Place cleanly in the upper-right comfort zone of primary screen with gentle cascade
    let step = (cascade_index % 6) as f64 * 28.0;
    let default_x = (primary.0 + primary.2 - w - 36.0 - step).max(primary.0 + 24.0);
    let default_y = (primary.1 + 72.0 + step).min((primary.1 + primary.3 - h - 36.0).max(primary.1 + 24.0));
    (default_x, default_y, w, h)
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub fn generate_sticky_id() -> String {
    let millis = now_millis();
    let seq = STICKY_ID_SEQ.fetch_add(1, Ordering::Relaxed) & 0xFFFF;
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .subsec_nanos()
        & 0xFFFF;
    format!("stk-{millis:x}-{nanos:x}-{seq:x}")
}

fn read_stickies_vec(data_dir: &Path) -> Vec<Value> {
    let path = data_dir.join("stickies.json");
    fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|val| val.as_array().cloned())
        .unwrap_or_default()
}

fn write_stickies_vec(
    data_dir: &Path,
    items: &[Value],
    tracker: &SelfWriteTracker,
) -> Result<(), String> {
    let pretty = serde_json::to_string_pretty(&Value::Array(items.to_vec()))
        .map_err(|e| format!("Failed to serialize stickies.json: {e}"))?;
    let _ = ensure_daily_snapshot(data_dir);
    let full_path = data_dir.join("stickies.json");
    tracker.record(&full_path);
    atomic_write_text(&full_path, &(pretty + "\n"))?;
    tracker.record(&full_path);
    Ok(())
}

/// Atomically merges a single StickyNote into `<dataDir>/stickies.json` (LWW by `updatedAt`).
/// Caller must hold `StickyState.shard_lock`.
pub fn upsert_sticky_in_file(
    data_dir: &Path,
    incoming: Value,
    tracker: &SelfWriteTracker,
) -> Result<Value, String> {
    let id = incoming
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Sticky payload missing string id".to_string())?
        .to_string();
    validate_sticky_id(&id)?;

    let incoming_updated = incoming
        .get("updatedAt")
        .and_then(|v| v.as_u64())
        .unwrap_or_else(now_millis);

    let mut items = read_stickies_vec(data_dir);
    let mut stored = incoming.clone();
    let mut replaced = false;

    for existing in items.iter_mut() {
        if existing.get("id").and_then(|v| v.as_str()) == Some(id.as_str()) {
            let existing_updated = existing
                .get("updatedAt")
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            if incoming_updated >= existing_updated {
                *existing = incoming.clone();
                stored = incoming.clone();
            } else {
                stored = existing.clone();
            }
            replaced = true;
            break;
        }
    }

    if !replaced {
        items.push(incoming);
    }

    write_stickies_vec(data_dir, &items, tracker)?;
    Ok(stored)
}

/// Updates only the `pinned` flag of a sticky in `<dataDir>/stickies.json`.
/// Caller must hold `StickyState.shard_lock`.
pub fn update_sticky_pinned_in_file(
    data_dir: &Path,
    sticky_id: &str,
    pinned: bool,
    tracker: &SelfWriteTracker,
) -> Result<Option<Value>, String> {
    validate_sticky_id(sticky_id)?;
    let mut items = read_stickies_vec(data_dir);
    let mut updated_item = None;

    for item in items.iter_mut() {
        if item.get("id").and_then(|v| v.as_str()) == Some(sticky_id) {
            if let Some(obj) = item.as_object_mut() {
                obj.insert("pinned".to_string(), Value::Bool(pinned));
                obj.insert("updatedAt".to_string(), Value::from(now_millis()));
                updated_item = Some(Value::Object(obj.clone()));
            }
            break;
        }
    }

    if updated_item.is_some() {
        write_stickies_vec(data_dir, &items, tracker)?;
    }
    Ok(updated_item)
}

pub fn is_sticky_value_empty(val: &Value) -> bool {
    let title = val
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let content = val
        .get("content")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    title.is_empty() && content.is_empty()
}

/// Removes a sticky record completely from `<dataDir>/stickies.json` (used when discarding empty stickies).
/// Caller must hold `StickyState.shard_lock`.
pub fn remove_sticky_from_file(
    data_dir: &Path,
    sticky_id: &str,
    tracker: &SelfWriteTracker,
) -> Result<bool, String> {
    validate_sticky_id(sticky_id)?;
    let mut items = read_stickies_vec(data_dir);
    let before = items.len();
    items.retain(|item| item.get("id").and_then(|v| v.as_str()) != Some(sticky_id));
    if items.len() != before {
        write_stickies_vec(data_dir, &items, tracker)?;
        return Ok(true);
    }
    Ok(false)
}

/// Removes any active empty stickies left on disk so empty cards never accumulate.
/// Caller must hold `StickyState.shard_lock`.
#[cfg(test)]
pub fn prune_empty_stickies_in_file(
    data_dir: &Path,
    tracker: &SelfWriteTracker,
) -> Result<Vec<String>, String> {
    prune_empty_and_collect_auto_open(data_dir, tracker).map(|(removed, _)| removed)
}

pub fn normalize_sticky_color(color: Option<&str>) -> &'static str {
    match color.unwrap_or("yellow") {
        "yellow" => "yellow",
        "blue" => "blue",
        "green" => "green",
        "pink" => "pink",
        "purple" => "purple",
        "graphite" => "graphite",
        _ => "yellow",
    }
}

pub fn find_sticky_in_file(data_dir: &Path, sticky_id: &str) -> Option<Value> {
    let items = read_stickies_vec(data_dir);
    items
        .into_iter()
        .find(|item| item.get("id").and_then(|v| v.as_str()) == Some(sticky_id))
}

pub fn list_auto_open_stickies(data_dir: &Path) -> Vec<(String, bool)> {
    read_stickies_vec(data_dir)
        .into_iter()
        .filter_map(|item| {
            let deleted = item.get("deletedAt").is_some_and(|v| !v.is_null());
            if deleted || is_sticky_value_empty(&item) {
                return None;
            }
            let auto_open = item.get("autoOpen").and_then(|v| v.as_bool()).unwrap_or(false);
            if !auto_open {
                return None;
            }
            let id = item.get("id").and_then(|v| v.as_str())?.to_string();
            validate_sticky_id(&id).ok()?;
            let pinned = item.get("pinned").and_then(|v| v.as_bool()).unwrap_or(true);
            Some((id, pinned))
        })
        .collect()
}

#[cfg(target_os = "macos")]
mod macos_sticky_panel {
    use super::clamp_opacity;
    use objc2_app_kit::{NSWindowCollectionBehavior, NSWindowStyleMask};
    use tauri::{AppHandle, Manager, WebviewWindow};
    use tauri_nspanel::{tauri_panel, ManagerExt, PanelHandle, PanelLevel, WebviewWindowExt};

    tauri_panel! {
        panel!(StickyNotePanel {
            config: {
                can_become_key_window: true,
                is_floating_panel: true
            }
        })
    }

    pub fn apply_panel_style(panel: &PanelHandle<tauri::Wry>, pinned: bool, opacity: f64) {
        panel.set_hides_on_deactivate(false);
        panel.set_released_when_closed(false);
        panel.set_transparent(true);
        panel.set_has_shadow(true);
        panel.set_alpha_value(clamp_opacity(opacity));

        if pinned {
            panel.set_floating_panel(true);
            panel.set_works_when_modal(true);
            let _ = panel.add_style_mask(NSWindowStyleMask::NonactivatingPanel);
            panel.set_level(PanelLevel::Status.value());
            panel.set_collection_behavior(
                NSWindowCollectionBehavior::CanJoinAllSpaces
                    | NSWindowCollectionBehavior::FullScreenAuxiliary
                    | NSWindowCollectionBehavior::Stationary
                    | NSWindowCollectionBehavior::IgnoresCycle
                    | NSWindowCollectionBehavior::from_bits_retain(1 << 18),
            );
        } else {
            panel.set_floating_panel(false);
            panel.set_works_when_modal(false);
            let cur_mask = panel.as_panel().styleMask();
            let next_mask = cur_mask & !NSWindowStyleMask::NonactivatingPanel;
            let _ = panel.set_style_mask(next_mask);
            panel.set_level(PanelLevel::Normal.value());
            panel.set_collection_behavior(NSWindowCollectionBehavior::Default);
        }
    }

    pub fn ensure_and_show_on_main(
        app: &AppHandle,
        win: &WebviewWindow,
        label: &str,
        pinned: bool,
        opacity: f64,
        focus: bool,
    ) {
        if crate::is_window_destroying(label) {
            return;
        }
        let panel = match app.get_webview_panel(label) {
            Ok(existing) => Some(existing),
            Err(_) => match win.to_panel::<StickyNotePanel>() {
                Ok(created) => Some(created),
                Err(err) => {
                    eprintln!("[Anchor] Failed to convert sticky {label} to NSPanel: {err}");
                    None
                }
            },
        };

        if let Some(panel) = panel {
            apply_panel_style(&panel, pinned, opacity);
            if pinned {
                panel.order_front_regardless();
            }
            if focus {
                panel.show_and_make_key();
            } else {
                panel.show();
            }
        } else {
            let _ = win.set_always_on_top(pinned);
            let _ = win.show();
            if focus {
                let _ = win.set_focus();
            }
        }
    }

    pub fn update_pin_on_main(app: &AppHandle, label: &str, pinned: bool, opacity: f64) {
        if let Ok(panel) = app.get_webview_panel(label) {
            apply_panel_style(&panel, pinned, opacity);
            if pinned {
                panel.order_front_regardless();
            }
        }
    }

    pub fn update_opacity_on_main(app: &AppHandle, label: &str, opacity: f64) {
        if let Ok(panel) = app.get_webview_panel(label) {
            panel.set_alpha_value(clamp_opacity(opacity));
        }
    }

    pub fn hide_panel_on_main(app: &AppHandle, label: &str) {
        if let Ok(panel) = app.get_webview_panel(label) {
            panel.hide();
        } else if let Some(win) = app.get_webview_window(label) {
            let _ = win.hide();
        }
    }

    /// 在主线程通过销毁门控安全还原便签 NSPanel 为原始 NSWindow 并触发异步销毁
    pub fn destroy_panel_on_main(app: &AppHandle, label: &str) {
        if crate::is_window_destroying(label) {
            return;
        }
        let existing_panel = app.get_webview_panel(label).ok();
        if existing_panel.is_none() && app.get_webview_window(label).is_none() {
            return;
        }
        if !crate::try_begin_window_destroy(label) {
            return;
        }
        // IMPORTANT: Do NOT call `app.remove_webview_panel(label)` before `panel.to_window()`.
        // `to_window()` itself removes the panel from `WebviewPanelManager`, clears its delegate,
        // sets `releasedWhenClosed = false`, and restores the original Tao NSWindow ObjC class.
        // Calling `remove_webview_panel` first caused `to_window()` to return `None`, leaving the
        // window swizzled as `NSPanel` and crashing AppKit on subsequent `win.destroy()`.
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
                return;
            }
        }
        crate::abort_window_destroy(label);
    }
}

pub fn sanitize_scale_factor(sf: f64) -> f64 {
    if sf.is_finite() && sf > 0.0 {
        sf
    } else {
        1.0
    }
}

/// Ensures the primary monitor (if known) is placed first so newly created stickies always
/// cascade cleanly onto the primary screen regardless of OS monitor enumeration order.
pub fn order_screens_primary_first(
    primary: Option<(f64, f64, f64, f64)>,
    monitors: Vec<(f64, f64, f64, f64)>,
) -> Vec<(f64, f64, f64, f64)> {
    let mut rects = Vec::with_capacity(monitors.len() + 1);
    if let Some(p) = primary {
        rects.push(p);
    }
    for m in monitors {
        let is_dup = rects.iter().any(|existing| {
            (existing.0 - m.0).abs() < 1.0
                && (existing.1 - m.1).abs() < 1.0
                && (existing.2 - m.2).abs() < 1.0
                && (existing.3 - m.3).abs() < 1.0
        });
        if !is_dup {
            rects.push(m);
        }
    }
    rects
}

/// 获取主显示器缩放因子作为 Windows 虚拟桌面统一位置换算基准，避免异缩放多屏下便签坐标偏移
fn primary_scale_factor(app: &AppHandle) -> f64 {
    app.primary_monitor()
        .ok()
        .flatten()
        .map(|m| sanitize_scale_factor(m.scale_factor()))
        .unwrap_or(1.0)
}

fn monitor_to_logical_rect(m: &tauri::Monitor, pos_scale: f64) -> (f64, f64, f64, f64) {
    let pos = m.position();
    let size = m.size();
    #[cfg(target_os = "windows")]
    {
        (
            pos.x as f64 / pos_scale,
            pos.y as f64 / pos_scale,
            size.width as f64 / pos_scale,
            size.height as f64 / pos_scale,
        )
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = pos_scale;
        let size_sf = sanitize_scale_factor(m.scale_factor());
        (
            pos.x as f64 / size_sf,
            pos.y as f64 / size_sf,
            size.width as f64 / size_sf,
            size.height as f64 / size_sf,
        )
    }
}

fn collect_logical_screens(app: &AppHandle) -> Vec<(f64, f64, f64, f64)> {
    let pos_sf = primary_scale_factor(app);
    let primary = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| monitor_to_logical_rect(&m, pos_sf));
    let monitors = app
        .available_monitors()
        .map(|list| {
            list.iter()
                .map(|m| monitor_to_logical_rect(m, pos_sf))
                .collect()
        })
        .unwrap_or_default();
    order_screens_primary_first(primary, monitors)
}

fn emit_open_ids(app: &AppHandle, open_ids: &[String]) {
    let _ = app.emit("workspace://sticky-windows-changed", open_ids.to_vec());
}

pub fn capture_window_bounds(app: &AppHandle, win: &WebviewWindow, sticky_id: &str) {
    let Some(state) = app.try_state::<StickyState>() else {
        return;
    };
    if !state.is_open(sticky_id) {
        return;
    }
    let size_sf = sanitize_scale_factor(win.scale_factor().unwrap_or(1.0));
    #[cfg(target_os = "windows")]
    let pos_sf = primary_scale_factor(app);
    #[cfg(not(target_os = "windows"))]
    let pos_sf = size_sf;

    let pos = win.outer_position().ok();
    let size = win.inner_size().ok();
    if pos.is_none() && size.is_none() {
        return;
    }
    state.update_bounds_debounced(sticky_id, |b| {
        if let Some(p) = pos {
            b.x = Some((p.x as f64 / pos_sf).round());
            b.y = Some((p.y as f64 / pos_sf).round());
        }
        if let Some(s) = size {
            let w = (s.width as f64 / size_sf).round();
            let h = (s.height as f64 / size_sf).round();
            if w >= MIN_STICKY_WIDTH && h >= MIN_STICKY_HEIGHT {
                b.width = w;
                b.height = h;
            }
        }
    });
}

pub fn open_sticky_window(
    app: &AppHandle,
    sticky_id: &str,
    pinned: bool,
    offset_from_id: Option<&str>,
    focus: bool,
) -> Result<StickyBounds, String> {
    open_sticky_window_inner(app, sticky_id, pinned, offset_from_id, focus, false, None)
}

/// Opens a brand-new empty draft sticky window WITHOUT writing an empty entry to `stickies.json`.
/// The sticky is persisted only once the user types actual content.
pub fn open_new_draft_sticky_window(
    app: &AppHandle,
    color: Option<&str>,
    offset_from_id: Option<&str>,
) -> Result<String, String> {
    let id = generate_sticky_id();
    let valid_color = normalize_sticky_color(color);
    open_sticky_window_inner(app, &id, true, offset_from_id, true, true, Some(valid_color))?;
    Ok(id)
}

fn open_sticky_window_inner(
    app: &AppHandle,
    sticky_id: &str,
    pinned: bool,
    offset_from_id: Option<&str>,
    focus: bool,
    is_draft: bool,
    draft_color: Option<&str>,
) -> Result<StickyBounds, String> {
    let label = sticky_label(sticky_id)?;
    if !crate::wait_until_window_not_destroying(&label, std::time::Duration::from_secs(5)) {
        return Err(format!("便签窗口 {label} 正在销毁，请稍后重试"));
    }
    let state = app.state::<StickyState>();

    // If already open, focus & ensure pin/opacity state
    if let Some(win) = app.get_webview_window(&label) {
        let bounds = state.get_bounds(sticky_id);
        let open_ids = state.mark_open(sticky_id);
        emit_open_ids(app, &open_ids);

        #[cfg(target_os = "macos")]
        {
            let app_c = app.clone();
            let win_c = win.clone();
            let label_c = label.clone();
            let opacity = bounds.opacity;
            let _ = app.run_on_main_thread(move || {
                macos_sticky_panel::ensure_and_show_on_main(
                    &app_c, &win_c, &label_c, pinned, opacity, focus,
                );
            });
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = win.set_always_on_top(pinned);
            let _ = win.unminimize();
            let _ = win.show();
            if focus {
                let _ = win.set_focus();
            }
        }
        return Ok(bounds);
    }

    let mut bounds = state.get_bounds(sticky_id);
    if bounds.x.is_none() || bounds.y.is_none() {
        if let Some(ref_id) = offset_from_id {
            let ref_bounds = state.get_bounds(ref_id);
            if let (Some(rx), Some(ry)) = (ref_bounds.x, ref_bounds.y) {
                bounds.x = Some(rx + 28.0);
                bounds.y = Some(ry + 28.0);
                bounds.width = ref_bounds.width;
                bounds.height = ref_bounds.height;
            }
        }
    }

    let screens = collect_logical_screens(app);
    let cascade_idx = state.list_open().len();
    let (x, y, w, h) = clamp_bounds_to_screens(&bounds, &screens, cascade_idx);
    let saved = state.update_bounds(sticky_id, |b| {
        b.x = Some(x);
        b.y = Some(y);
        b.width = w;
        b.height = h;
    });

    let url = if is_draft {
        format!(
            "index.html#sticky/{sticky_id}?draft=1&color={}",
            draft_color.unwrap_or("yellow")
        )
    } else {
        format!("index.html#sticky/{sticky_id}")
    };
    let win = WebviewWindowBuilder::new(app, &label, WebviewUrl::App(url.into()))
        .title("Anchor Sticky")
        .inner_size(w, h)
        .min_inner_size(MIN_STICKY_WIDTH, MIN_STICKY_HEIGHT)
        .position(x, y)
        .resizable(true)
        .decorations(false)
        .transparent(true)
        .always_on_top(pinned)
        .skip_taskbar(true)
        .visible(false)
        .build()
        .map_err(|e| format!("Failed to create sticky window {label}: {e}"))?;

    let _ = win.set_size(LogicalSize::new(w, h));
    #[cfg(target_os = "windows")]
    {
        let pos_sf = primary_scale_factor(app);
        let _ = win.set_position(PhysicalPosition::new(
            (x * pos_sf).round() as i32,
            (y * pos_sf).round() as i32,
        ));
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = win.set_position(LogicalPosition::new(x, y));
    }

    let open_ids = state.mark_open(sticky_id);
    emit_open_ids(app, &open_ids);

    #[cfg(target_os = "macos")]
    {
        let app_c = app.clone();
        let win_c = win.clone();
        let label_c = label.clone();
        let opacity = saved.opacity;
        let _ = app.run_on_main_thread(move || {
            macos_sticky_panel::ensure_and_show_on_main(
                &app_c, &win_c, &label_c, pinned, opacity, focus,
            );
        });
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = win.set_always_on_top(pinned);
        let _ = win.unminimize();
        if let Err(err) = win.show() {
            let open_ids = state.mark_closed(sticky_id);
            emit_open_ids(app, &open_ids);
            let _ = win.destroy();
            return Err(format!("Failed to show sticky window {label}: {err}"));
        }
        if focus {
            let _ = win.set_focus();
        }
    }

    Ok(saved)
}

pub fn close_sticky_window(
    app: &AppHandle,
    sticky_id: &str,
    data_dir: Option<&Path>,
    tracker: Option<&SelfWriteTracker>,
) -> Result<(), String> {
    let label = sticky_label(sticky_id)?;
    let mut discarded_empty = false;

    if let (Some(dir), Some(trk), Some(state)) = (data_dir, tracker, app.try_state::<StickyState>())
    {
        let _guard = state.shard_lock.lock().unwrap();
        match find_sticky_in_file(dir, sticky_id) {
            None => {
                // Draft that was never saved — discard its temporary bounds too
                discarded_empty = true;
            }
            Some(existing) => {
                let deleted = existing.get("deletedAt").is_some_and(|v| !v.is_null());
                if !deleted && is_sticky_value_empty(&existing) {
                    let _ = remove_sticky_from_file(dir, sticky_id, trk);
                    discarded_empty = true;
                }
            }
        }
    }

    if !discarded_empty {
        if let Some(win) = app.get_webview_window(&label) {
            capture_window_bounds(app, &win, sticky_id);
        }
    }

    if let Some(state) = app.try_state::<StickyState>() {
        if discarded_empty {
            state.remove_bounds(sticky_id);
            let _ = app.emit("workspace://sticky-removed", sticky_id.to_string());
        } else {
            state.flush_bounds_now();
        }
        let open_ids = state.mark_closed(sticky_id);
        emit_open_ids(app, &open_ids);
    }

    let has_window = app.get_webview_window(&label).is_some();
    if !has_window {
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        let app_hide = app.clone();
        let label_hide = label.clone();
        let _ = app.run_on_main_thread(move || {
            macos_sticky_panel::hide_panel_on_main(&app_hide, &label_hide);
        });

        // Defer native NSPanel -> NSWindow restoration + destroy slightly so any in-flight
        // WKWebView IPC reply originating from this window finishes cleanly before teardown.
        let app_destroy = app.clone();
        let label_destroy = label.clone();
        let sid_owned = sticky_id.to_string();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(40));
            let still_closed = app_destroy
                .try_state::<StickyState>()
                .map(|s| !s.is_open(&sid_owned))
                .unwrap_or(true);
            if still_closed {
                let app_main = app_destroy.clone();
                let _ = app_destroy.run_on_main_thread(move || {
                    macos_sticky_panel::destroy_panel_on_main(&app_main, &label_destroy);
                });
            }
        });
    }

    #[cfg(not(target_os = "macos"))]
    {
        if let Some(win) = app.get_webview_window(&label) {
            let _ = win.hide();
        }
        let app_destroy = app.clone();
        let label_destroy = label.clone();
        let sid_owned = sticky_id.to_string();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(40));
            let still_closed = app_destroy
                .try_state::<StickyState>()
                .map(|s| !s.is_open(&sid_owned))
                .unwrap_or(true);
            if still_closed {
                // 销毁 Windows WebView2 窗口必须回到主事件循环线程执行
                let app_main = app_destroy.clone();
                let _ = app_destroy.run_on_main_thread(move || {
                    if let Some(win) = app_main.get_webview_window(&label_destroy) {
                        let _ = win.destroy();
                    }
                });
            }
        });
    }

    Ok(())
}

pub fn close_all_sticky_windows(
    app: &AppHandle,
    data_dir: Option<&Path>,
    tracker: Option<&SelfWriteTracker>,
) {
    let ids = app
        .try_state::<StickyState>()
        .map(|s| s.list_open())
        .unwrap_or_default();
    for id in ids {
        let _ = close_sticky_window(app, &id, data_dir, tracker);
    }
    if let Some(state) = app.try_state::<StickyState>() {
        state.flush_bounds_now();
    }
}

pub fn apply_sticky_pinned(app: &AppHandle, sticky_id: &str, pinned: bool) -> Result<(), String> {
    let label = sticky_label(sticky_id)?;
    let opacity = app
        .try_state::<StickyState>()
        .map(|s| s.get_bounds(sticky_id).opacity)
        .unwrap_or(1.0);

    if let Some(win) = app.get_webview_window(&label) {
        #[cfg(target_os = "macos")]
        {
            let app_c = app.clone();
            let label_c = label.clone();
            let _ = win;
            let _ = app.run_on_main_thread(move || {
                macos_sticky_panel::update_pin_on_main(&app_c, &label_c, pinned, opacity);
            });
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = win.set_always_on_top(pinned);
        }
    }
    Ok(())
}

pub fn apply_sticky_opacity(app: &AppHandle, sticky_id: &str, opacity: f64) -> Result<f64, String> {
    let label = sticky_label(sticky_id)?;
    let clamped = clamp_opacity(opacity);
    if let Some(state) = app.try_state::<StickyState>() {
        state.update_bounds(sticky_id, |b| {
            b.opacity = clamped;
        });
    }

    #[cfg(target_os = "macos")]
    {
        if app.get_webview_window(&label).is_some() {
            let app_c = app.clone();
            let label_c = label.clone();
            let _ = app.run_on_main_thread(move || {
                macos_sticky_panel::update_opacity_on_main(&app_c, &label_c, clamped);
            });
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = label;
    }

    Ok(clamped)
}

/// Single-pass startup helper: reads `stickies.json` at most once, prunes any empty active
/// stickies, and returns `(removed_ids, auto_open_entries)`.
pub fn prune_empty_and_collect_auto_open(
    data_dir: &Path,
    tracker: &SelfWriteTracker,
) -> Result<(Vec<String>, Vec<(String, bool)>), String> {
    let path = data_dir.join("stickies.json");
    if !path.is_file() {
        return Ok((Vec::new(), Vec::new()));
    }
    let mut items = fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|val| val.as_array().cloned())
        .unwrap_or_default();

    let mut removed_ids = Vec::new();
    let mut auto_open = Vec::new();
    items.retain(|item| {
        let deleted = item.get("deletedAt").is_some_and(|v| !v.is_null());
        if !deleted && is_sticky_value_empty(item) {
            if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
                removed_ids.push(id.to_string());
            }
            return false;
        }
        if !deleted
            && item
                .get("autoOpen")
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
        {
            if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
                if validate_sticky_id(id).is_ok() {
                    let pinned = item.get("pinned").and_then(|v| v.as_bool()).unwrap_or(true);
                    auto_open.push((id.to_string(), pinned));
                }
            }
        }
        true
    });

    if !removed_ids.is_empty() {
        write_stickies_vec(data_dir, &items, tracker)?;
    }

    Ok((removed_ids, auto_open))
}

/// Prunes any leftover empty stickies on startup, then opens ONLY non-empty stickies
/// explicitly marked `autoOpen: true` (default is false).
pub fn open_auto_open_stickies(app: &AppHandle, data_dir: &Path, tracker: &SelfWriteTracker) {
    let to_open = if let Some(state) = app.try_state::<StickyState>() {
        let (removed, auto_open) = {
            let _guard = state.shard_lock.lock().unwrap();
            prune_empty_and_collect_auto_open(data_dir, tracker).unwrap_or_default()
        };
        for id in removed {
            state.remove_bounds(&id);
        }
        auto_open
    } else {
        list_auto_open_stickies(data_dir)
    };
    for (id, pinned) in to_open {
        let _ = open_sticky_window(app, &id, pinned, None, false);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tempfile::TempDir;

    #[test]
    fn validates_sticky_ids_strictly() {
        assert!(validate_sticky_id("stk-123_abc").is_ok());
        assert!(validate_sticky_id("").is_err());
        assert!(validate_sticky_id("../evil").is_err());
        assert!(validate_sticky_id("a/b").is_err());
        assert!(validate_sticky_id("space bad").is_err());
    }

    #[test]
    fn clamps_offscreen_bounds_back_to_primary_monitor() {
        let screens = vec![(0.0, 0.0, 1440.0, 900.0)];
        let offscreen = StickyBounds {
            x: Some(3200.0),
            y: Some(120.0),
            width: 300.0,
            height: 320.0,
            opacity: 1.0,
        };
        let (x, y, w, h) = clamp_bounds_to_screens(&offscreen, &screens, 0);
        assert!(x >= 0.0 && x + w <= 1440.0);
        assert!(y >= 0.0 && y + h <= 900.0);

        let onscreen = StickyBounds {
            x: Some(200.0),
            y: Some(150.0),
            width: 280.0,
            height: 260.0,
            opacity: 0.9,
        };
        assert_eq!(
            clamp_bounds_to_screens(&onscreen, &screens, 0),
            (200.0, 150.0, 280.0, 260.0)
        );
    }

    #[test]
    fn saves_and_loads_sticky_bounds_map() {
        let tmp = TempDir::new().unwrap();
        let path = tmp.path().join("sticky-bounds.json");
        let mut map = HashMap::new();
        map.insert(
            "stk-1".to_string(),
            StickyBounds {
                x: Some(120.0),
                y: Some(80.0),
                width: 310.0,
                height: 340.0,
                opacity: 0.88,
            },
        );
        save_bounds_map(&path, &map).unwrap();
        let loaded = load_bounds_map(&path);
        assert_eq!(loaded.get("stk-1").unwrap().opacity, 0.88);
        assert_eq!(loaded.get("stk-1").unwrap().x, Some(120.0));
    }

    #[test]
    fn upsert_sticky_respects_lww_and_filters_auto_open() {
        let tmp = TempDir::new().unwrap();
        let tracker = SelfWriteTracker::default();

        upsert_sticky_in_file(
            tmp.path(),
            json!({
                "id": "stk-a",
                "title": "v1",
                "content": "hello",
                "color": "yellow",
                "pinned": true,
                "autoOpen": false,
                "createdAt": 100,
                "updatedAt": 200
            }),
            &tracker,
        )
        .unwrap();

        // Older write must NOT clobber newer write
        let kept = upsert_sticky_in_file(
            tmp.path(),
            json!({
                "id": "stk-a",
                "title": "stale",
                "content": "stale",
                "color": "blue",
                "pinned": false,
                "autoOpen": true,
                "createdAt": 100,
                "updatedAt": 150
            }),
            &tracker,
        )
        .unwrap();
        assert_eq!(kept["title"], "v1");

        // Second sticky with autoOpen = true, third deleted with autoOpen = true
        upsert_sticky_in_file(
            tmp.path(),
            json!({
                "id": "stk-b",
                "title": "keep open",
                "content": "",
                "color": "blue",
                "pinned": false,
                "autoOpen": true,
                "createdAt": 100,
                "updatedAt": 300
            }),
            &tracker,
        )
        .unwrap();
        upsert_sticky_in_file(
            tmp.path(),
            json!({
                "id": "stk-c",
                "title": "deleted",
                "content": "",
                "color": "pink",
                "pinned": true,
                "autoOpen": true,
                "createdAt": 100,
                "updatedAt": 350,
                "deletedAt": 350
            }),
            &tracker,
        )
        .unwrap();

        let auto_list = list_auto_open_stickies(tmp.path());
        assert_eq!(auto_list, vec![("stk-b".to_string(), false)]);

        // Empty active stickies are pruned cleanly while non-empty ones remain intact
        upsert_sticky_in_file(
            tmp.path(),
            json!({
                "id": "stk-empty",
                "title": "   ",
                "content": "\n  ",
                "color": "yellow",
                "pinned": true,
                "autoOpen": true,
                "createdAt": 400,
                "updatedAt": 400
            }),
            &tracker,
        )
        .unwrap();
        assert_eq!(list_auto_open_stickies(tmp.path()), vec![("stk-b".to_string(), false)]);
        let pruned = prune_empty_stickies_in_file(tmp.path(), &tracker).unwrap();
        assert_eq!(pruned, vec!["stk-empty".to_string()]);
        assert!(find_sticky_in_file(tmp.path(), "stk-empty").is_none());
        assert!(find_sticky_in_file(tmp.path(), "stk-a").is_some());
    }

    #[test]
    fn generates_unique_valid_sticky_ids_under_rapid_calls() {
        let mut seen = HashSet::new();
        for _ in 0..64 {
            let id = generate_sticky_id();
            assert!(validate_sticky_id(&id).is_ok(), "invalid generated id: {id}");
            assert!(seen.insert(id.clone()), "duplicate generated id: {id}");
        }
    }

    #[test]
    fn orders_primary_monitor_first_and_sanitizes_scale_factor() {
        assert_eq!(sanitize_scale_factor(1.5), 1.5);
        assert_eq!(sanitize_scale_factor(0.0), 1.0);
        assert_eq!(sanitize_scale_factor(-2.0), 1.0);
        assert_eq!(sanitize_scale_factor(f64::NAN), 1.0);

        let ordered = order_screens_primary_first(
            Some((0.0, 0.0, 1280.0, 720.0)),
            vec![
                (-1920.0, 0.0, 1920.0, 1080.0),
                (0.0, 0.0, 1280.0, 720.0),
                (1280.0, 0.0, 1920.0, 1080.0),
            ],
        );
        assert_eq!(ordered.len(), 3);
        assert_eq!(ordered[0], (0.0, 0.0, 1280.0, 720.0));
        assert_eq!(ordered[1], (-1920.0, 0.0, 1920.0, 1080.0));
    }

    #[test]
    fn single_pass_startup_sticky_helper_prunes_empty_and_skips_missing_file() {
        let tmp = TempDir::new().unwrap();
        let tracker = SelfWriteTracker::default();

        // Missing stickies.json returns empty without creating a file
        let (removed, auto_open) = prune_empty_and_collect_auto_open(tmp.path(), &tracker).unwrap();
        assert!(removed.is_empty());
        assert!(auto_open.is_empty());
        assert!(!tmp.path().join("stickies.json").exists());

        upsert_sticky_in_file(
            tmp.path(),
            json!({
                "id": "stk-auto",
                "title": "",
                "content": "remember",
                "color": "yellow",
                "pinned": true,
                "autoOpen": true,
                "createdAt": 100,
                "updatedAt": 100
            }),
            &tracker,
        )
        .unwrap();
        upsert_sticky_in_file(
            tmp.path(),
            json!({
                "id": "stk-blank",
                "title": "  ",
                "content": "\n",
                "color": "blue",
                "pinned": false,
                "autoOpen": true,
                "createdAt": 101,
                "updatedAt": 101
            }),
            &tracker,
        )
        .unwrap();

        let (removed2, auto_open2) =
            prune_empty_and_collect_auto_open(tmp.path(), &tracker).unwrap();
        assert_eq!(removed2, vec!["stk-blank".to_string()]);
        assert_eq!(auto_open2, vec![("stk-auto".to_string(), true)]);
        assert!(find_sticky_in_file(tmp.path(), "stk-blank").is_none());
    }
}
