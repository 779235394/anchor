use crate::clipboard_store::{
    compute_sha256_hex, generate_thumbnail_png, matches_ignored_app, now_millis,
    prepare_source_app_icon, ClipboardItem, ClipboardStats, ClipboardStore, ClipboardTextSource,
    SourceAppMeta, MAX_CLIPBOARD_IMAGE_BYTES,
};
use crate::permissions;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

#[cfg(target_os = "macos")]
use crate::clipboard_macos as platform;
#[cfg(target_os = "windows")]
use crate::clipboard_win as platform;

pub const CLIPBOARD_WINDOW_LABEL: &str = "clipboard-clothesline";
pub const CLIPBOARD_WINDOW_HEIGHT: f64 = 348.0;
const SELF_WRITE_SUPPRESS_TTL: Duration = Duration::from_secs(5);
const SELF_WRITE_HISTORY_CAP: usize = 8;

#[derive(Debug)]
pub enum ClipboardPayload {
    Empty,
    Skipped,
    Text { text: String, source: SourceAppMeta },
    Image { png_bytes: Vec<u8>, source: SourceAppMeta },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PasteClipboardResult {
    pub copied: bool,
    pub auto_pasted: bool,
    pub needs_accessibility_permission: bool,
    pub prompted_permission: bool,
}

#[derive(Debug, Clone)]
pub struct ClipboardPolicy {
    pub enabled: bool,
    pub retention: String,
    pub max_size_mb: u32,
    pub ignored_apps: Vec<String>,
}

#[derive(Default)]
struct SelfWriteGuard {
    /// 保留近期多条自写内容哈希队列，防止连续快速复制/截图时旧哈希被覆盖触发回环重复采集
    entries: Vec<(String, Instant)>,
}

impl SelfWriteGuard {
    /// 清理已超出防回环时间窗口的历史哈希
    fn prune_expired(&mut self, now: Instant) {
        self.entries
            .retain(|(_, at)| now.duration_since(*at) <= SELF_WRITE_SUPPRESS_TTL);
    }

    /// 记录一次由 Anchor 自身写入系统剪贴板的内容哈希
    fn record(&mut self, hash: String, now: Instant) {
        self.prune_expired(now);
        if let Some(pos) = self.entries.iter().position(|(h, _)| h == &hash) {
            self.entries.remove(pos);
        }
        self.entries.push((hash, now));
        if self.entries.len() > SELF_WRITE_HISTORY_CAP {
            let overflow = self.entries.len() - SELF_WRITE_HISTORY_CAP;
            self.entries.drain(0..overflow);
        }
    }

    /// 判断目标哈希是否仍在自写抑制窗口内
    fn should_suppress(&mut self, hash: &str, now: Instant) -> bool {
        self.prune_expired(now);
        self.entries.iter().any(|(saved, _)| saved == hash)
    }
}

pub struct ClipboardRuntime {
    store: Mutex<ClipboardStore>,
    policy: Mutex<ClipboardPolicy>,
    paused: AtomicBool,
    suppress_blur_hide: AtomicBool,
    self_write: Mutex<SelfWriteGuard>,
    accessibility_prompted: AtomicBool,
    prev_target: Mutex<Option<isize>>,
}

impl ClipboardRuntime {
    pub fn new(cache_dir: PathBuf, policy: ClipboardPolicy) -> Arc<Self> {
        let mut store = ClipboardStore::open(cache_dir);
        let _ = store.enforce_policy(&policy.retention, policy.max_size_mb, now_millis());
        Arc::new(Self {
            store: Mutex::new(store),
            policy: Mutex::new(policy),
            paused: AtomicBool::new(false),
            suppress_blur_hide: AtomicBool::new(false),
            self_write: Mutex::new(SelfWriteGuard::default()),
            accessibility_prompted: AtomicBool::new(false),
            prev_target: Mutex::new(None),
        })
    }

    pub fn is_paused(&self) -> bool {
        self.paused.load(Ordering::Relaxed)
    }

    pub fn set_paused(&self, app: &AppHandle, paused: bool) -> bool {
        self.paused.store(paused, Ordering::SeqCst);
        let stats = self.stats();
        self.broadcast_updated(app, &stats);
        crate::tray::update_tray_clipboard_paused(app, paused);
        paused
    }

    pub fn set_blur_hide_suppressed(&self, suppressed: bool) {
        self.suppress_blur_hide.store(suppressed, Ordering::SeqCst);
    }

    pub fn is_blur_hide_suppressed(&self) -> bool {
        self.suppress_blur_hide.load(Ordering::Relaxed)
    }

    /// 判断当前是否处于允许后台采集剪贴板的状态（未暂停且总开关已开启）
    pub fn is_capturing(&self) -> bool {
        if self.is_paused() {
            return false;
        }
        self.policy.lock().unwrap().enabled
    }

    pub fn list_items(&self) -> Vec<ClipboardItem> {
        self.store.lock().unwrap().list_items()
    }

    pub fn get_item(&self, id: &str) -> Option<ClipboardItem> {
        self.store.lock().unwrap().get_item(id)
    }

    pub fn read_asset_bytes(&self, rel_path: &str) -> Result<Vec<u8>, String> {
        let path = self.store.lock().unwrap().resolve_asset_path(rel_path)?;
        fs::read(&path).map_err(|e| format!("Failed to read clipboard asset: {e}"))
    }

    /// 按需读取剪贴板条目的完整文本（内联文本直接返回，外置大文本释放锁后读取 `.txt` 原文）
    pub fn read_item_full_text(&self, id: &str) -> Result<String, String> {
        let src = self.store.lock().unwrap().resolve_item_text_source(id)?;
        match src {
            ClipboardTextSource::Inline(text) => Ok(text),
            ClipboardTextSource::ExternalFile(path) => fs::read_to_string(&path)
                .map_err(|e| format!("Failed to read external clipboard text: {e}")),
        }
    }

    pub fn cache_dir(&self) -> PathBuf {
        self.store.lock().unwrap().cache_dir().to_path_buf()
    }

    pub fn stats(&self) -> ClipboardStats {
        let paused = self.is_paused();
        self.store.lock().unwrap().stats(paused)
    }

    pub fn sync_policy(&self, app: &AppHandle, next: ClipboardPolicy) {
        let retention = next.retention.clone();
        let max_mb = next.max_size_mb;
        {
            let mut guard = self.policy.lock().unwrap();
            *guard = next;
        }
        let removed = self
            .store
            .lock()
            .unwrap()
            .enforce_policy(&retention, max_mb, now_millis())
            .unwrap_or(0);
        if removed > 0 {
            let stats = self.stats();
            self.broadcast_updated(app, &stats);
        }
    }

    pub fn enforce_current_policy(&self, app: &AppHandle) {
        let (retention, max_mb) = {
            let p = self.policy.lock().unwrap();
            (p.retention.clone(), p.max_size_mb)
        };
        let removed = self
            .store
            .lock()
            .unwrap()
            .enforce_policy(&retention, max_mb, now_millis())
            .unwrap_or(0);
        if removed > 0 {
            let stats = self.stats();
            self.broadcast_updated(app, &stats);
        }
    }

    pub fn on_app_exit(&self) {
        let retention = self.policy.lock().unwrap().retention.clone();
        if retention == "session" {
            // Per ADR-023 & Q13: session exit clears non-favorite items while preserving favorites.
            let _ = self.store.lock().unwrap().clear_history(false);
        }
    }

    pub fn toggle_favorite(&self, app: &AppHandle, id: &str) -> Result<ClipboardItem, String> {
        let updated = self.store.lock().unwrap().toggle_favorite(id)?;
        let stats = self.stats();
        self.broadcast_updated(app, &stats);
        Ok(updated)
    }

    pub fn rename_item(
        &self,
        app: &AppHandle,
        id: &str,
        title: Option<String>,
    ) -> Result<ClipboardItem, String> {
        let updated = self.store.lock().unwrap().rename_item(id, title)?;
        let stats = self.stats();
        self.broadcast_updated(app, &stats);
        Ok(updated)
    }

    pub fn delete_item(&self, app: &AppHandle, id: &str) -> Result<bool, String> {
        let removed = self.store.lock().unwrap().delete_item(id)?;
        if removed {
            let stats = self.stats();
            self.broadcast_updated(app, &stats);
        }
        Ok(removed)
    }

    pub fn clear_history(&self, app: &AppHandle, include_favorites: bool) -> Result<usize, String> {
        let removed = self.store.lock().unwrap().clear_history(include_favorites)?;
        let stats = self.stats();
        self.broadcast_updated(app, &stats);
        Ok(removed)
    }

    fn record_self_write_hash(&self, hash: String) {
        self.self_write.lock().unwrap().record(hash, Instant::now());
    }

    fn is_self_write(&self, hash: &str) -> bool {
        self.self_write
            .lock()
            .unwrap()
            .should_suppress(hash, Instant::now())
    }

    fn broadcast_updated(&self, app: &AppHandle, stats: &ClipboardStats) {
        let _ = app.emit_to(CLIPBOARD_WINDOW_LABEL, "clipboard://updated", stats);
        let _ = app.emit_to("main", "clipboard://updated", stats);
    }

    /// Processes a newly detected OS clipboard change through the strict ADR-023 pipeline:
    /// Enabled/Paused -> Privacy/File skip -> Ignored apps -> Size guard -> Self-write suppression -> Store & Enforce.
    pub fn ingest_external_payload(&self, app: &AppHandle, payload: ClipboardPayload) {
        if self.is_paused() {
            return;
        }
        let policy = self.policy.lock().unwrap().clone();
        if !policy.enabled {
            return;
        }

        let now = now_millis();
        let inserted = match payload {
            ClipboardPayload::Empty | ClipboardPayload::Skipped => None,
            ClipboardPayload::Text { text, source } => {
                if matches_ignored_app(&policy.ignored_apps, &source.app_id, &source.app_name) {
                    return;
                }
                let hash = compute_sha256_hex(text.as_bytes());
                if self.is_self_write(&hash) {
                    return;
                }
                let needs_icon_decode = source.icon_png.is_some()
                    && !self.store.lock().unwrap().has_cached_app_style(&source);
                let prepared_icon = if needs_icon_decode {
                    Some(prepare_source_app_icon(&source))
                } else {
                    None
                };
                if self.is_paused() || !self.policy.lock().unwrap().enabled {
                    return;
                }
                let mut store = self.store.lock().unwrap();
                let res = store
                    .upsert_text_prepared(text, hash, &source, prepared_icon.as_ref(), now)
                    .ok()
                    .flatten();
                if res.is_some() {
                    let _ = store.enforce_policy(&policy.retention, policy.max_size_mb, now);
                }
                res
            }
            ClipboardPayload::Image { png_bytes, source } => {
                if png_bytes.is_empty() || png_bytes.len() > MAX_CLIPBOARD_IMAGE_BYTES {
                    return;
                }
                if matches_ignored_app(&policy.ignored_apps, &source.app_id, &source.app_name) {
                    return;
                }
                let hash = compute_sha256_hex(&png_bytes);
                if self.is_self_write(&hash) {
                    return;
                }
                // 先短持锁查重并判断应用图标是否需锁外解码，未命中则释放锁在锁外执行图片与图标编解码
                let (dup_hit, needs_icon_decode) = {
                    let mut store = self.store.lock().unwrap();
                    let needs_icon = source.icon_png.is_some() && !store.has_cached_app_style(&source);
                    if !needs_icon {
                        let dup = store
                            .touch_duplicate_image(&hash, &source, None, now)
                            .ok()
                            .flatten();
                        (dup, false)
                    } else {
                        (None, true)
                    }
                };
                if dup_hit.is_some() {
                    dup_hit
                } else {
                    let prepared_icon = if needs_icon_decode {
                        Some(prepare_source_app_icon(&source))
                    } else {
                        None
                    };
                    let dup_after_icon = if needs_icon_decode {
                        if self.is_paused() || !self.policy.lock().unwrap().enabled {
                            return;
                        }
                        self.store
                            .lock()
                            .unwrap()
                            .touch_duplicate_image(&hash, &source, prepared_icon.as_ref(), now)
                            .ok()
                            .flatten()
                    } else {
                        None
                    };
                    if dup_after_icon.is_some() {
                        dup_after_icon
                    } else {
                        let Ok((width, height, thumb_bytes)) = generate_thumbnail_png(&png_bytes)
                        else {
                            return;
                        };
                        // 锁外大图编解码耗时期间若用户已暂停或关闭采集，跳过本次迟到落盘
                        if self.is_paused() || !self.policy.lock().unwrap().enabled {
                            return;
                        }
                        let mut store = self.store.lock().unwrap();
                        let res = store
                            .insert_prepared_image(
                                &png_bytes,
                                hash,
                                width,
                                height,
                                &thumb_bytes,
                                &source,
                                prepared_icon.as_ref(),
                                now,
                            )
                            .ok();
                        if res.is_some() {
                            let _ =
                                store.enforce_policy(&policy.retention, policy.max_size_mb, now);
                        }
                        res
                    }
                }
            }
        };

        if inserted.is_some() {
            let stats = self.stats();
            self.broadcast_updated(app, &stats);
        }
    }

    /// Writes an Anchor screenshot image directly to OS clipboard AND clipboard history with
    /// self-write suppression so it appears exactly once under "Anchor 截图".
    pub fn record_anchor_screenshot_image(
        &self,
        app: &AppHandle,
        png_bytes: &[u8],
    ) -> Result<Option<ClipboardItem>, String> {
        if png_bytes.is_empty() {
            return Err("截图图片内容为空".to_string());
        }
        if png_bytes.len() > MAX_CLIPBOARD_IMAGE_BYTES {
            return Err("截图图片超过 20 MB 上限".to_string());
        }

        let hash = compute_sha256_hex(png_bytes);
        self.record_self_write_hash(hash.clone());
        write_png_to_os_clipboard(png_bytes)?;

        let policy = self.policy.lock().unwrap().clone();
        if !policy.enabled || self.is_paused() {
            return Ok(None);
        }

        let now = now_millis();
        let source = SourceAppMeta::anchor_screenshot();
        let dup_item = {
            let mut store = self.store.lock().unwrap();
            store.touch_duplicate_image(&hash, &source, None, now)?
        };
        let item = if dup_item.is_some() {
            dup_item
        } else {
            // 在锁外完成截图缩略图解码与缩放，避免阻塞晾衣绳主读路径
            let (width, height, thumb_bytes) = generate_thumbnail_png(png_bytes)?;
            let mut store = self.store.lock().unwrap();
            let inserted = store.insert_prepared_image(
                png_bytes,
                hash,
                width,
                height,
                &thumb_bytes,
                &source,
                None,
                now,
            )?;
            let _ = store.enforce_policy(&policy.retention, policy.max_size_mb, now);
            Some(inserted)
        };
        if item.is_some() {
            let stats = self.stats();
            self.broadcast_updated(app, &stats);
        }
        Ok(item)
    }

    /// Writes an Anchor magnifier color hex (`#RRGGBB`) to OS clipboard & clipboard history.
    pub fn record_anchor_screenshot_color(
        &self,
        app: &AppHandle,
        hex_color: &str,
    ) -> Result<Option<ClipboardItem>, String> {
        let trimmed = hex_color.trim().to_string();
        if trimmed.is_empty() {
            return Ok(None);
        }
        let hash = compute_sha256_hex(trimmed.as_bytes());
        self.record_self_write_hash(hash);
        write_text_to_os_clipboard(&trimmed)?;

        let policy = self.policy.lock().unwrap().clone();
        if !policy.enabled || self.is_paused() {
            return Ok(None);
        }

        let now = now_millis();
        let item = {
            let mut store = self.store.lock().unwrap();
            let res = store.upsert_text(trimmed, &SourceAppMeta::anchor_screenshot(), now)?;
            if res.is_some() {
                let _ = store.enforce_policy(&policy.retention, policy.max_size_mb, now);
            }
            res
        };
        if item.is_some() {
            let stats = self.stats();
            self.broadcast_updated(app, &stats);
        }
        Ok(item)
    }

    /// 将截图 OCR / 翻译文本原样写入系统剪贴板与历史记录（保留首尾空格与代码缩进，不执行 `.trim()`）
    pub fn record_anchor_screenshot_text(
        &self,
        app: &AppHandle,
        text: &str,
    ) -> Result<Option<ClipboardItem>, String> {
        if text.trim().is_empty() {
            return Ok(None);
        }
        let raw = text.to_string();
        let hash = compute_sha256_hex(raw.as_bytes());
        self.record_self_write_hash(hash);
        write_text_to_os_clipboard(&raw)?;

        let policy = self.policy.lock().unwrap().clone();
        if !policy.enabled || self.is_paused() {
            return Ok(None);
        }

        let now = now_millis();
        let item = {
            let mut store = self.store.lock().unwrap();
            let res = store.upsert_text(raw, &SourceAppMeta::anchor_screenshot(), now)?;
            if res.is_some() {
                let _ = store.enforce_policy(&policy.retention, policy.max_size_mb, now);
            }
            res
        };
        if item.is_some() {
            let stats = self.stats();
            self.broadcast_updated(app, &stats);
        }
        Ok(item)
    }

    pub fn copy_item_to_os_clipboard(&self, app: &AppHandle, id: &str) -> Result<ClipboardItem, String> {
        let item = self
            .get_item(id)
            .ok_or_else(|| "剪贴板条目不存在或已被清理".to_string())?;
        self.write_item_to_os(&item)?;

        let touched = self
            .store
            .lock()
            .unwrap()
            .touch_item_top(id, now_millis())?
            .unwrap_or(item);
        let stats = self.stats();
        self.broadcast_updated(app, &stats);
        Ok(touched)
    }

    /// 将指定剪贴板条目写入系统剪贴板；外置大文本文件缺失时明确返回错误，绝不静默粘贴截断预览
    fn write_item_to_os(&self, item: &ClipboardItem) -> Result<(), String> {
        if item.kind == "image" {
            let rel = item
                .image_rel_path
                .as_deref()
                .ok_or_else(|| "图片缓存路径缺失".to_string())?;
            let bytes = self.read_asset_bytes(rel)?;
            self.record_self_write_hash(item.content_hash.clone());
            write_png_to_os_clipboard(&bytes)?;
        } else {
            let text = if let Some(rel) = item.text_rel_path.as_deref() {
                let bytes = self.read_asset_bytes(rel)?;
                String::from_utf8(bytes)
                    .map_err(|e| format!("外置剪贴板文本编码异常：{e}"))?
            } else {
                item.text
                    .clone()
                    .ok_or_else(|| "文本内容缺失".to_string())?
            };
            self.record_self_write_hash(item.content_hash.clone());
            write_text_to_os_clipboard(&text)?;
        }
        Ok(())
    }

    /// 回填剪贴板条目并安全恢复原前台窗口粘贴（无有效外部目标时仅复制不误贴）
    pub fn paste_item_blocking(&self, app: &AppHandle, id: &str) -> Result<PasteClipboardResult, String> {
        let _ = self.copy_item_to_os_clipboard(app, id)?;
        self.set_blur_hide_suppressed(false);

        let target = *self.prev_target.lock().unwrap();
        let Some(target_id) = target else {
            hide_clothesline_window(app)?;
            return Ok(PasteClipboardResult {
                copied: true,
                auto_pasted: false,
                needs_accessibility_permission: false,
                prompted_permission: false,
            });
        };

        // Check Accessibility permission on macOS before synthesizing Cmd+V
        if !permissions::check_accessibility_permission() {
            hide_clothesline_window(app)?;
            let already_prompted = self.accessibility_prompted.swap(true, Ordering::SeqCst);
            let prompted = !already_prompted;
            if prompted {
                let _ = permissions::request_accessibility_permission();
            }
            return Ok(PasteClipboardResult {
                copied: true,
                auto_pasted: false,
                needs_accessibility_permission: true,
                prompted_permission: prompted,
            });
        }

        #[cfg(target_os = "macos")]
        {
            // 在主线程顺序执行「隐藏浮窗 → 激活原目标应用」，消除后台竞态并等待目标应用确认成为前台
            platform::hide_and_reactivate_target(app, target_id);
            let deadline = std::time::Instant::now() + Duration::from_millis(300);
            let mut focused = false;
            while std::time::Instant::now() < deadline {
                if platform::is_target_frontmost(target_id) {
                    focused = true;
                    break;
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            if !focused {
                return Ok(PasteClipboardResult {
                    copied: true,
                    auto_pasted: false,
                    needs_accessibility_permission: false,
                    prompted_permission: false,
                });
            }
            std::thread::sleep(Duration::from_millis(25));
            let pasted = simulate_os_paste().is_ok();
            return Ok(PasteClipboardResult {
                copied: true,
                auto_pasted: pasted,
                needs_accessibility_permission: false,
                prompted_permission: false,
            });
        }

        #[cfg(target_os = "windows")]
        {
            // Windows 必须先移交前台权并切回目标窗口，再隐藏自身浮窗，防止触发系统前台锁
            reactivate_previous_target(target_id);
            hide_clothesline_window(app)?;
            std::thread::sleep(Duration::from_millis(65));
            let pasted = simulate_os_paste().is_ok();
            return Ok(PasteClipboardResult {
                copied: true,
                auto_pasted: pasted,
                needs_accessibility_permission: false,
                prompted_permission: false,
            });
        }

        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            let _ = target_id;
            hide_clothesline_window(app)?;
            Ok(PasteClipboardResult {
                copied: true,
                auto_pasted: false,
                needs_accessibility_permission: false,
                prompted_permission: false,
            })
        }
    }

    /// 每次显示浮窗前无条件覆写上一个外部前台窗口目标（自身窗口或无外部焦点时清为 `None`，防止旧 PID/HWND 误贴）
    pub fn snapshot_focus_before_show(&self) {
        *self.prev_target.lock().unwrap() = snapshot_os_frontmost_target();
    }

    pub fn toggle_window(&self, app: &AppHandle) -> Result<(), String> {
        let paused = self.is_paused();
        let target_arc = app.state::<Arc<ClipboardRuntime>>().inner().clone();
        toggle_os_clothesline_window(app, paused, move || {
            target_arc.snapshot_focus_before_show();
        })
    }
}

pub fn write_text_to_os_clipboard(text: &str) -> Result<(), String> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        platform::write_text_to_clipboard(text)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = text;
        Err("Clipboard write unsupported on this platform".to_string())
    }
}

pub fn write_png_to_os_clipboard(png_bytes: &[u8]) -> Result<(), String> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        platform::write_png_to_clipboard(png_bytes)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = png_bytes;
        Err("Clipboard image write unsupported on this platform".to_string())
    }
}

fn snapshot_os_frontmost_target() -> Option<isize> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        platform::snapshot_frontmost_target()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        None
    }
}

#[cfg(target_os = "windows")]
fn reactivate_previous_target(target_id: isize) {
    platform::reactivate_target(target_id);
}

fn simulate_os_paste() -> Result<(), String> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        platform::simulate_paste_shortcut()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Err("Auto paste unsupported on this platform".to_string())
    }
}

pub fn ensure_clothesline_window(app: &AppHandle) -> Result<(), String> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        platform::ensure_clothesline_window(app).map(|_| ())
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = app;
        Ok(())
    }
}

fn toggle_os_clothesline_window(
    app: &AppHandle,
    paused: bool,
    on_before_show: impl FnOnce() + Send + 'static,
) -> Result<(), String> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        platform::toggle_clothesline_window(app, paused, on_before_show)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (app, paused, on_before_show);
        Ok(())
    }
}

pub fn hide_clothesline_window(app: &AppHandle) -> Result<(), String> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        platform::hide_clothesline_window(app)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = app;
        Ok(())
    }
}

/// 安全销毁闲置晾衣绳隐藏窗以回收 WebView 内存（由主线程销毁闭包二次核查开关与可见性）
pub fn destroy_clothesline_window(
    app: &AppHandle,
    should_destroy: impl FnOnce(&AppHandle) -> bool + Send + 'static,
) {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        platform::destroy_clothesline_window(app, should_destroy);
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (app, should_destroy);
    }
}

pub fn is_clothesline_visible(app: &AppHandle) -> bool {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        platform::is_clothesline_visible(app)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = app;
        false
    }
}

/// Starts OS clipboard listener & hourly retention cleanup background task.
pub fn start_clipboard_background_tasks(app: AppHandle, runtime: Arc<ClipboardRuntime>) {
    // 1. OS clipboard monitoring
    #[cfg(target_os = "macos")]
    {
        let app_c = app.clone();
        let rt_c = runtime.clone();
        std::thread::spawn(move || {
            // Initialize to current pasteboard changeCount so pre-existing clipboard contents on boot
            // are not suddenly imported as brand-new copies.
            let mut last_count = objc2::rc::autoreleasepool(|_| platform::current_change_count());
            loop {
                if !rt_c.is_capturing() {
                    // 暂停采集或关闭总开关时退避至 1s 轮询，仅同步 changeCount 避免重开后追录旧内容
                    std::thread::sleep(Duration::from_millis(1000));
                    objc2::rc::autoreleasepool(|_| {
                        last_count = platform::current_change_count();
                    });
                    continue;
                }
                std::thread::sleep(Duration::from_millis(350));
                objc2::rc::autoreleasepool(|_| {
                    let cur = platform::current_change_count();
                    if cur != last_count {
                        // 先推进版本号再判断采集开关，避免停录期间复制的内容在重新开启后被追录
                        last_count = cur;
                        if !rt_c.is_capturing() {
                            return;
                        }
                        let payload = platform::read_system_clipboard(&app_c);
                        rt_c.ingest_external_payload(&app_c, payload);
                    }
                });
            }
        });
    }

    #[cfg(target_os = "windows")]
    {
        let app_c = app.clone();
        let rt_c = runtime.clone();
        platform::spawn_win_clipboard_listener(Box::new(move || {
            if !rt_c.is_capturing() {
                return;
            }
            let payload = platform::read_system_clipboard();
            rt_c.ingest_external_payload(&app_c, payload);
        }));
    }

    // 2. Hourly TTL / LRU cache sweep
    let app_sweep = app;
    let rt_sweep = runtime;
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(3600));
        rt_sweep.enforce_current_policy(&app_sweep);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn self_write_guard_suppresses_matching_hash_within_two_seconds_only() {
        let mut guard = SelfWriteGuard::default();
        let t0 = Instant::now();
        guard.record("abc123".to_string(), t0);

        assert!(guard.should_suppress("abc123", t0 + Duration::from_millis(500)));
        assert!(guard.should_suppress("abc123", t0 + Duration::from_secs(4)));
        assert!(!guard.should_suppress("other", t0 + Duration::from_millis(500)));
        assert!(!guard.should_suppress("abc123", t0 + Duration::from_secs(6)));
    }
}
