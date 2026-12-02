use crate::storage::atomic_write_text;
use image::imageops::FilterType;
use image::{GenericImageView, ImageFormat};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

pub const MAX_CLIPBOARD_TEXT_BYTES: usize = 512 * 1024;
pub const MAX_CLIPBOARD_IMAGE_BYTES: usize = 20 * 1024 * 1024;
pub const MAX_CLIPBOARD_TITLE_CHARS: usize = 80;
pub const THUMB_MAX_EDGE: u32 = 420;
pub const DEFAULT_ACCENT_HEX: &str = "#64748B";
pub const ANCHOR_SCREENSHOT_APP_ID: &str = "anchor.screenshot";
pub const ANCHOR_SCREENSHOT_APP_NAME: &str = "Anchor 截图";
pub const ANCHOR_SCREENSHOT_COLOR: &str = "#2563EB";

static CLIP_ID_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardItem {
    pub id: String,
    pub kind: String, // "text" | "image"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sub_kind: Option<String>, // "plain" | "url" | "color"
    pub content_hash: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub char_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_rel_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumb_rel_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_height: Option<u32>,
    pub byte_size: u64,
    pub source_app_name: String,
    pub source_app_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_app_icon_rel_path: Option<String>,
    pub source_app_color: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default)]
    pub favorite: bool,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardHistoryIndex {
    pub version: u32,
    #[serde(default)]
    pub items: Vec<ClipboardItem>,
}

impl Default for ClipboardHistoryIndex {
    fn default() -> Self {
        Self {
            version: 1,
            items: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardRecentApp {
    pub app_id: String,
    pub app_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon_rel_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardStats {
    pub total_count: usize,
    pub favorite_count: usize,
    pub total_bytes: u64,
    pub favorite_bytes: u64,
    pub paused: bool,
    pub cache_dir: String,
    pub recent_apps: Vec<ClipboardRecentApp>,
}

#[derive(Debug, Clone)]
pub struct SourceAppMeta {
    pub app_id: String,
    pub app_name: String,
    pub icon_png: Option<Vec<u8>>,
    pub forced_color: Option<String>,
}

impl SourceAppMeta {
    pub fn anchor_screenshot() -> Self {
        Self {
            app_id: ANCHOR_SCREENSHOT_APP_ID.to_string(),
            app_name: ANCHOR_SCREENSHOT_APP_NAME.to_string(),
            icon_png: None,
            forced_color: Some(ANCHOR_SCREENSHOT_COLOR.to_string()),
        }
    }

    pub fn unknown() -> Self {
        Self {
            app_id: "system.unknown".to_string(),
            app_name: "系统".to_string(),
            icon_png: None,
            forced_color: None,
        }
    }
}

pub fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub fn compute_sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn generate_clipboard_id(now_ms: u64) -> String {
    let seq = CLIP_ID_SEQ.fetch_add(1, Ordering::Relaxed) & 0xFFFF;
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .subsec_nanos()
        & 0xFFFF;
    format!("cb_{now_ms:x}_{nanos:x}_{seq:x}")
}

pub fn classify_text_sub_kind(text: &str) -> &'static str {
    let trimmed = text.trim();
    if trimmed.is_empty() || trimmed.contains('\n') || trimmed.contains('\r') {
        return "plain";
    }
    if is_color_string(trimmed) {
        return "color";
    }
    let lower = trimmed.to_ascii_lowercase();
    if (lower.starts_with("http://") || lower.starts_with("https://"))
        && !trimmed.chars().any(char::is_whitespace)
        && trimmed.len() > 10
    {
        return "url";
    }
    "plain"
}

fn is_color_string(s: &str) -> bool {
    if let Some(hex) = s.strip_prefix('#') {
        return matches!(hex.len(), 3 | 6 | 8) && hex.chars().all(|c| c.is_ascii_hexdigit());
    }
    let lower = s.to_ascii_lowercase();
    if let Some(inner) = lower
        .strip_prefix("rgb(")
        .or_else(|| lower.strip_prefix("rgba("))
        .and_then(|rest| rest.strip_suffix(')'))
    {
        let parts: Vec<&str> = inner.split(',').map(str::trim).collect();
        if parts.len() != 3 && parts.len() != 4 {
            return false;
        }
        for c in &parts[0..3] {
            if c.parse::<u8>().is_err() {
                return false;
            }
        }
        if parts.len() == 4 {
            if let Ok(a) = parts[3].parse::<f32>() {
                return a.is_finite() && (0.0..=1.0).contains(&a);
            }
            return false;
        }
        return true;
    }
    false
}

/// Curated fallback brand colors when app icon is monochrome or unavailable.
pub fn fallback_app_color(app_id: &str, app_name: &str) -> &'static str {
    let hay = format!("{} {}", app_id.to_ascii_lowercase(), app_name.to_ascii_lowercase());
    if hay.contains("anchor.screenshot") {
        return ANCHOR_SCREENSHOT_COLOR;
    }
    if hay.contains("wechat") || hay.contains("xinwechat") || hay.contains("微信") {
        return "#07C160";
    }
    if hay.contains("intellij") || hay.contains("jetbrains") || hay.contains("idea") {
        return "#F3265A";
    }
    if hay.contains("vscode") || hay.contains("code.exe") || hay.contains("visual studio code") {
        return "#007ACC";
    }
    if hay.contains("cursor") {
        return "#3B82F6";
    }
    if hay.contains("figma") {
        return "#7C3AED";
    }
    if hay.contains("chrome") || hay.contains("edge") || hay.contains("safari") || hay.contains("arc")
    {
        return "#3B82F6";
    }
    if hay.contains("feishu") || hay.contains("lark") || hay.contains("飞书") {
        return "#3370FF";
    }
    if hay.contains("dingtalk") || hay.contains("钉钉") {
        return "#0089FF";
    }
    if hay.contains("slack") {
        return "#4A154B";
    }
    if hay.contains("terminal") || hay.contains("iterm") || hay.contains("warp") || hay.contains("powershell")
    {
        return "#334155";
    }
    DEFAULT_ACCENT_HEX
}

/// Extracts a vivid representative accent hex color from an RGBA buffer (e.g. a 64x64 app icon).
pub fn extract_dominant_accent_hex(rgba: &[u8]) -> Option<String> {
    if rgba.len() < 4 {
        return None;
    }
    // Quantize RGB into 16x16x16 buckets, weighted by saturation so vivid brand colors win
    // over white/black/gray backgrounds.
    let mut buckets: HashMap<(u8, u8, u8), (f64, f64, f64, f64)> = HashMap::new();
    for px in rgba.chunks_exact(4) {
        let a = px[3];
        if a < 140 {
            continue;
        }
        let r = px[0] as f64;
        let g = px[1] as f64;
        let b = px[2] as f64;
        let max_c = r.max(g).max(b);
        let min_c = r.min(g).min(b);
        let delta = max_c - min_c;
        if max_c < 28.0 || min_c > 235.0 {
            continue;
        }
        let sat = if max_c > 0.0 { delta / max_c } else { 0.0 };
        if sat < 0.22 {
            continue;
        }
        let weight = sat * sat * (a as f64 / 255.0);
        let key = (px[0] / 16, px[1] / 16, px[2] / 16);
        let entry = buckets.entry(key).or_insert((0.0, 0.0, 0.0, 0.0));
        entry.0 += weight;
        entry.1 += r * weight;
        entry.2 += g * weight;
        entry.3 += b * weight;
    }

    let best = buckets
        .into_values()
        .max_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal))?;
    if best.0 <= 0.5 {
        return None;
    }
    let mut r = (best.1 / best.0).round().clamp(0.0, 255.0) as u8;
    let mut g = (best.2 / best.0).round().clamp(0.0, 255.0) as u8;
    let mut b = (best.3 / best.0).round().clamp(0.0, 255.0) as u8;

    // Ensure sufficient contrast for white text on the header banner by darkening overly bright colors.
    let luma = 0.299 * (r as f64) + 0.587 * (g as f64) + 0.114 * (b as f64);
    if luma > 185.0 {
        let scale = 172.0 / luma;
        r = ((r as f64) * scale).round().clamp(0.0, 255.0) as u8;
        g = ((g as f64) * scale).round().clamp(0.0, 255.0) as u8;
        b = ((b as f64) * scale).round().clamp(0.0, 255.0) as u8;
    }

    Some(format!("#{r:02X}{g:02X}{b:02X}"))
}

pub fn retention_ttl_ms(retention: &str) -> Option<u64> {
    const HOUR: u64 = 3_600_000;
    const DAY: u64 = 24 * HOUR;
    match retention.trim() {
        "24h" => Some(DAY),
        "3d" => Some(3 * DAY),
        "7d" => Some(7 * DAY),
        "14d" => Some(14 * DAY),
        "30d" => Some(30 * DAY),
        "session" => None,
        _ => Some(7 * DAY),
    }
}

pub fn normalize_clipboard_title(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() {
        return None;
    }
    let single_line = trimmed
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if single_line.is_empty() {
        return None;
    }
    let clamped: String = single_line.chars().take(MAX_CLIPBOARD_TITLE_CHARS).collect();
    Some(clamped)
}

pub fn matches_ignored_app(ignored_apps: &[String], app_id: &str, app_name: &str) -> bool {
    if ignored_apps.is_empty() {
        return false;
    }
    let id_l = app_id.trim().to_ascii_lowercase();
    let name_l = app_name.trim().to_ascii_lowercase();
    ignored_apps.iter().any(|pattern| {
        let p = pattern.trim().to_ascii_lowercase();
        if p.is_empty() {
            return false;
        }
        (!id_l.is_empty() && (id_l == p || id_l.contains(&p)))
            || (!name_l.is_empty() && (name_l == p || name_l.contains(&p)))
    })
}

fn generate_thumbnail_png(png_bytes: &[u8]) -> Result<(u32, u32, Vec<u8>), String> {
    let img = image::load_from_memory(png_bytes)
        .map_err(|e| format!("Failed to decode clipboard image: {e}"))?;
    let (w, h) = img.dimensions();
    if w == 0 || h == 0 {
        return Err("Clipboard image has zero dimensions".to_string());
    }
    let max_edge = w.max(h);
    let thumb_img = if max_edge > THUMB_MAX_EDGE {
        let ratio = THUMB_MAX_EDGE as f64 / max_edge as f64;
        let tw = ((w as f64 * ratio).round() as u32).max(1);
        let th = ((h as f64 * ratio).round() as u32).max(1);
        img.resize_exact(tw, th, FilterType::Triangle)
    } else {
        img
    };

    let mut buf = Cursor::new(Vec::new());
    thumb_img
        .write_to(&mut buf, ImageFormat::Png)
        .map_err(|e| format!("Failed to encode clipboard thumbnail: {e}"))?;
    Ok((w, h, buf.into_inner()))
}

#[allow(dead_code)]
pub fn encode_rgba_to_png(rgba: &[u8], width: u32, height: u32) -> Result<Vec<u8>, String> {
    let img_buf = image::RgbaImage::from_raw(width, height, rgba.to_vec())
        .ok_or_else(|| "Invalid RGBA buffer dimensions".to_string())?;
    let mut out = Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba8(img_buf)
        .write_to(&mut out, ImageFormat::Png)
        .map_err(|e| format!("Failed to encode RGBA to PNG: {e}"))?;
    Ok(out.into_inner())
}

pub struct ClipboardStore {
    cache_dir: PathBuf,
    index_path: PathBuf,
    items: Vec<ClipboardItem>,
    app_style_cache: HashMap<String, (Option<String>, String)>,
}

impl ClipboardStore {
    pub fn open(cache_dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(cache_dir.join("images"));
        let _ = fs::create_dir_all(cache_dir.join("app-icons"));
        let index_path = cache_dir.join("index.json");
        let mut items = fs::read_to_string(&index_path)
            .ok()
            .and_then(|raw| serde_json::from_str::<ClipboardHistoryIndex>(&raw).ok())
            .map(|idx| idx.items)
            .unwrap_or_default();

        // Sort newest-first and drop orphaned image items whose backing files were wiped externally.
        items.retain(|item| {
            if item.kind == "image" {
                if let Some(rel) = item.image_rel_path.as_deref() {
                    return resolve_safe_rel(&cache_dir, rel)
                        .map(|p| p.is_file())
                        .unwrap_or(false);
                }
                return false;
            }
            true
        });
        items.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then(b.created_at.cmp(&a.created_at)));

        Self {
            cache_dir,
            index_path,
            items,
            app_style_cache: HashMap::new(),
        }
    }

    pub fn cache_dir(&self) -> &Path {
        &self.cache_dir
    }

    pub fn list_items(&self) -> Vec<ClipboardItem> {
        self.items.clone()
    }

    pub fn get_item(&self, id: &str) -> Option<ClipboardItem> {
        self.items.iter().find(|it| it.id == id).cloned()
    }

    pub fn resolve_asset_path(&self, rel_path: &str) -> Result<PathBuf, String> {
        resolve_safe_rel(&self.cache_dir, rel_path)
    }

    fn persist_index(&self) -> Result<(), String> {
        let payload = ClipboardHistoryIndex {
            version: 1,
            items: self.items.clone(),
        };
        let pretty = serde_json::to_string_pretty(&payload)
            .map_err(|e| format!("Failed to serialize clipboard index: {e}"))?;
        atomic_write_text(&self.index_path, &(pretty + "\n"))
    }

    fn resolve_app_icon_and_color(&mut self, source: &SourceAppMeta) -> (Option<String>, String) {
        if let Some(forced) = source.forced_color.as_ref() {
            if source.icon_png.is_none() {
                return (None, forced.clone());
            }
        }

        let cache_key = if !source.app_id.trim().is_empty() {
            source.app_id.trim().to_ascii_lowercase()
        } else {
            source.app_name.trim().to_ascii_lowercase()
        };

        if let Some(cached) = self.app_style_cache.get(&cache_key) {
            let color = source
                .forced_color
                .clone()
                .unwrap_or_else(|| cached.1.clone());
            return (cached.0.clone(), color);
        }

        let icon_hash = &compute_sha256_hex(cache_key.as_bytes())[..16];
        let icon_rel = format!("app-icons/{icon_hash}.png");
        let icon_full = self.cache_dir.join(&icon_rel);

        let mut extracted_color: Option<String> = None;
        let mut has_icon = icon_full.is_file();

        if let Some(raw_png) = source.icon_png.as_deref() {
            if !raw_png.is_empty() && raw_png.len() <= 2 * 1024 * 1024 {
                if let Ok(decoded) = image::load_from_memory(raw_png) {
                    let resized = decoded.resize_exact(64, 64, FilterType::Triangle);
                    let rgba = resized.to_rgba8();
                    extracted_color = extract_dominant_accent_hex(rgba.as_raw());
                    if !has_icon {
                        let mut encoded = Cursor::new(Vec::new());
                        if resized.write_to(&mut encoded, ImageFormat::Png).is_ok() {
                            let _ = fs::create_dir_all(self.cache_dir.join("app-icons"));
                            if fs::write(&icon_full, encoded.into_inner()).is_ok() {
                                has_icon = true;
                            }
                        }
                    }
                }
            }
        } else if has_icon {
            if let Ok(existing_bytes) = fs::read(&icon_full) {
                if let Ok(decoded) = image::load_from_memory(&existing_bytes) {
                    extracted_color = extract_dominant_accent_hex(decoded.to_rgba8().as_raw());
                }
            }
        }

        let final_color = source
            .forced_color
            .clone()
            .or(extracted_color)
            .unwrap_or_else(|| fallback_app_color(&source.app_id, &source.app_name).to_string());
        let final_rel = if has_icon { Some(icon_rel) } else { None };
        self.app_style_cache
            .insert(cache_key, (final_rel.clone(), final_color.clone()));
        (final_rel, final_color)
    }

    pub fn upsert_text(
        &mut self,
        text: String,
        source: &SourceAppMeta,
        now_ms: u64,
    ) -> Result<Option<ClipboardItem>, String> {
        if text.trim().is_empty() || text.len() > MAX_CLIPBOARD_TEXT_BYTES {
            return Ok(None);
        }

        let content_hash = compute_sha256_hex(text.as_bytes());
        let (icon_rel, app_color) = self.resolve_app_icon_and_color(source);

        if let Some(pos) = self
            .items
            .iter()
            .position(|it| it.kind == "text" && it.content_hash == content_hash)
        {
            let mut item = self.items.remove(pos);
            item.updated_at = now_ms;
            if !source.app_name.trim().is_empty() {
                item.source_app_name = source.app_name.clone();
                item.source_app_id = source.app_id.clone();
                if icon_rel.is_some() {
                    item.source_app_icon_rel_path = icon_rel;
                }
                item.source_app_color = app_color;
            }
            self.items.insert(0, item.clone());
            self.persist_index()?;
            return Ok(Some(item));
        }

        let id = generate_clipboard_id(now_ms);
        let sub_kind = classify_text_sub_kind(&text).to_string();
        let char_count = text.chars().count();
        let byte_size = text.len() as u64;

        let item = ClipboardItem {
            id,
            kind: "text".to_string(),
            sub_kind: Some(sub_kind),
            content_hash,
            text: Some(text),
            char_count: Some(char_count),
            image_rel_path: None,
            thumb_rel_path: None,
            image_width: None,
            image_height: None,
            byte_size,
            source_app_name: source.app_name.clone(),
            source_app_id: source.app_id.clone(),
            source_app_icon_rel_path: icon_rel,
            source_app_color: app_color,
            title: None,
            favorite: false,
            created_at: now_ms,
            updated_at: now_ms,
        };

        self.items.insert(0, item.clone());
        self.persist_index()?;
        Ok(Some(item))
    }

    pub fn upsert_image(
        &mut self,
        png_bytes: &[u8],
        source: &SourceAppMeta,
        now_ms: u64,
    ) -> Result<Option<ClipboardItem>, String> {
        if png_bytes.is_empty() || png_bytes.len() > MAX_CLIPBOARD_IMAGE_BYTES {
            return Ok(None);
        }

        let content_hash = compute_sha256_hex(png_bytes);
        let (icon_rel, app_color) = self.resolve_app_icon_and_color(source);

        if let Some(pos) = self
            .items
            .iter()
            .position(|it| it.kind == "image" && it.content_hash == content_hash)
        {
            let backing_exists = self.items[pos]
                .image_rel_path
                .as_deref()
                .and_then(|rel| resolve_safe_rel(&self.cache_dir, rel).ok())
                .map(|p| p.is_file())
                .unwrap_or(false);
            if backing_exists {
                let mut item = self.items.remove(pos);
                item.updated_at = now_ms;
                if !source.app_name.trim().is_empty() {
                    item.source_app_name = source.app_name.clone();
                    item.source_app_id = source.app_id.clone();
                    if icon_rel.is_some() {
                        item.source_app_icon_rel_path = icon_rel;
                    }
                    item.source_app_color = app_color;
                }
                self.items.insert(0, item.clone());
                self.persist_index()?;
                return Ok(Some(item));
            }
        }

        let (width, height, thumb_bytes) = generate_thumbnail_png(png_bytes)?;
        let id = generate_clipboard_id(now_ms);
        let image_rel = format!("images/{id}.png");
        let thumb_rel = format!("images/{id}.thumb.png");

        let _ = fs::create_dir_all(self.cache_dir.join("images"));
        fs::write(self.cache_dir.join(&image_rel), png_bytes)
            .map_err(|e| format!("Failed to write clipboard image: {e}"))?;
        fs::write(self.cache_dir.join(&thumb_rel), &thumb_bytes)
            .map_err(|e| format!("Failed to write clipboard thumbnail: {e}"))?;

        let byte_size = (png_bytes.len() + thumb_bytes.len()) as u64;
        let item = ClipboardItem {
            id,
            kind: "image".to_string(),
            sub_kind: None,
            content_hash,
            text: None,
            char_count: None,
            image_rel_path: Some(image_rel),
            thumb_rel_path: Some(thumb_rel),
            image_width: Some(width),
            image_height: Some(height),
            byte_size,
            source_app_name: source.app_name.clone(),
            source_app_id: source.app_id.clone(),
            source_app_icon_rel_path: icon_rel,
            source_app_color: app_color,
            title: None,
            favorite: false,
            created_at: now_ms,
            updated_at: now_ms,
        };

        self.items.insert(0, item.clone());
        self.persist_index()?;
        Ok(Some(item))
    }

    pub fn touch_item_top(&mut self, id: &str, now_ms: u64) -> Result<Option<ClipboardItem>, String> {
        let Some(pos) = self.items.iter().position(|it| it.id == id) else {
            return Ok(None);
        };
        let mut item = self.items.remove(pos);
        item.updated_at = now_ms;
        self.items.insert(0, item.clone());
        self.persist_index()?;
        Ok(Some(item))
    }

    pub fn toggle_favorite(&mut self, id: &str) -> Result<ClipboardItem, String> {
        let item = self
            .items
            .iter_mut()
            .find(|it| it.id == id)
            .ok_or_else(|| "剪贴板条目不存在".to_string())?;
        item.favorite = !item.favorite;
        let cloned = item.clone();
        self.persist_index()?;
        Ok(cloned)
    }

    pub fn rename_item(
        &mut self,
        id: &str,
        title: Option<String>,
    ) -> Result<ClipboardItem, String> {
        let normalized = normalize_clipboard_title(title.as_deref());
        let item = self
            .items
            .iter_mut()
            .find(|it| it.id == id)
            .ok_or_else(|| "剪贴板条目不存在".to_string())?;
        item.title = normalized;
        let cloned = item.clone();
        self.persist_index()?;
        Ok(cloned)
    }

    pub fn delete_item(&mut self, id: &str) -> Result<bool, String> {
        let Some(pos) = self.items.iter().position(|it| it.id == id) else {
            return Ok(false);
        };
        let removed = self.items.remove(pos);
        self.remove_item_files(&removed);
        self.persist_index()?;
        Ok(true)
    }

    pub fn clear_history(&mut self, include_favorites: bool) -> Result<usize, String> {
        let mut removed_count = 0usize;
        let mut kept = Vec::with_capacity(self.items.len());
        let old = std::mem::take(&mut self.items);
        for item in old {
            if !include_favorites && item.favorite {
                kept.push(item);
            } else {
                self.remove_item_files(&item);
                removed_count += 1;
            }
        }
        self.items = kept;
        if removed_count > 0 {
            self.persist_index()?;
        }
        Ok(removed_count)
    }

    /// Enforces TTL retention and max cache byte budget strictly on non-favorite items.
    /// Favorite items are ALWAYS preserved.
    pub fn enforce_policy(
        &mut self,
        retention: &str,
        max_size_mb: u32,
        now_ms: u64,
    ) -> Result<usize, String> {
        let mut removed = 0usize;

        if let Some(ttl_ms) = retention_ttl_ms(retention) {
            let cutoff = now_ms.saturating_sub(ttl_ms);
            let old = std::mem::take(&mut self.items);
            for item in old {
                if !item.favorite && item.updated_at < cutoff {
                    self.remove_item_files(&item);
                    removed += 1;
                } else {
                    self.items.push(item);
                }
            }
        }

        let max_bytes = (max_size_mb.max(1) as u64) * 1024 * 1024;
        let mut non_fav_bytes: u64 = self
            .items
            .iter()
            .filter(|it| !it.favorite)
            .map(|it| it.byte_size)
            .sum();

        while non_fav_bytes > max_bytes {
            // Evict oldest non-favorite item from the tail.
            if let Some(pos) = self.items.iter().rposition(|it| !it.favorite) {
                let evicted = self.items.remove(pos);
                non_fav_bytes = non_fav_bytes.saturating_sub(evicted.byte_size);
                self.remove_item_files(&evicted);
                removed += 1;
            } else {
                break;
            }
        }

        if removed > 0 {
            self.persist_index()?;
        }
        Ok(removed)
    }

    pub fn stats(&self, paused: bool) -> ClipboardStats {
        let mut favorite_count = 0usize;
        let mut total_bytes = 0u64;
        let mut favorite_bytes = 0u64;
        let mut seen_apps = HashSet::new();
        let mut recent_apps = Vec::new();

        for item in &self.items {
            total_bytes = total_bytes.saturating_add(item.byte_size);
            if item.favorite {
                favorite_count += 1;
                favorite_bytes = favorite_bytes.saturating_add(item.byte_size);
            }
            let key = item.source_app_id.trim().to_ascii_lowercase();
            if !key.is_empty()
                && key != ANCHOR_SCREENSHOT_APP_ID
                && key != "system.unknown"
                && seen_apps.insert(key)
            {
                recent_apps.push(ClipboardRecentApp {
                    app_id: item.source_app_id.clone(),
                    app_name: item.source_app_name.clone(),
                    icon_rel_path: item.source_app_icon_rel_path.clone(),
                });
            }
        }

        ClipboardStats {
            total_count: self.items.len(),
            favorite_count,
            total_bytes,
            favorite_bytes,
            paused,
            cache_dir: self.cache_dir.to_string_lossy().to_string(),
            recent_apps,
        }
    }

    fn remove_item_files(&self, item: &ClipboardItem) {
        if let Some(rel) = item.image_rel_path.as_deref() {
            if let Ok(path) = resolve_safe_rel(&self.cache_dir, rel) {
                let _ = fs::remove_file(path);
            }
        }
        if let Some(rel) = item.thumb_rel_path.as_deref() {
            if let Ok(path) = resolve_safe_rel(&self.cache_dir, rel) {
                let _ = fs::remove_file(path);
            }
        }
    }
}

fn resolve_safe_rel(cache_dir: &Path, rel_path: &str) -> Result<PathBuf, String> {
    let trimmed = rel_path.trim().replace('\\', "/");
    if trimmed.is_empty() || trimmed.contains("..") || trimmed.starts_with('/') {
        return Err(format!("Unsafe clipboard asset path: {rel_path}"));
    }
    let valid_prefix = trimmed.starts_with("images/") || trimmed.starts_with("app-icons/");
    if !valid_prefix {
        return Err(format!("Clipboard asset path outside allowed folder: {rel_path}"));
    }
    let parts: Vec<&str> = trimmed.split('/').collect();
    if parts.len() != 2 {
        return Err(format!("Invalid clipboard asset path depth: {rel_path}"));
    }
    let file_name = parts[1];
    if file_name.is_empty()
        || !file_name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
    {
        return Err(format!("Invalid clipboard asset filename: {rel_path}"));
    }
    Ok(cache_dir.join(parts[0]).join(file_name))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn make_solid_png(w: u32, h: u32, r: u8, g: u8, b: u8) -> Vec<u8> {
        let mut rgba = Vec::with_capacity((w * h * 4) as usize);
        for _ in 0..(w * h) {
            rgba.extend_from_slice(&[r, g, b, 255]);
        }
        encode_rgba_to_png(&rgba, w, h).expect("encode test png")
    }

    #[test]
    fn dedupes_text_preserves_favorite_and_bumps_to_top() {
        let tmp = TempDir::new().unwrap();
        let mut store = ClipboardStore::open(tmp.path().to_path_buf());
        let src = SourceAppMeta {
            app_id: "com.jetbrains.intellij".into(),
            app_name: "IntelliJ IDEA".into(),
            icon_png: None,
            forced_color: None,
        };

        let first = store
            .upsert_text("processCode".into(), &src, 1000)
            .unwrap()
            .unwrap();
        store.toggle_favorite(&first.id).unwrap();
        let _second = store
            .upsert_text("bpmn/feign/todo/read".into(), &src, 2000)
            .unwrap()
            .unwrap();

        // Re-copying identical text must dedupe, keep favorite=true, and bump to index 0.
        let bumped = store
            .upsert_text("processCode".into(), &src, 3000)
            .unwrap()
            .unwrap();
        assert_eq!(bumped.id, first.id);
        assert!(bumped.favorite);
        assert_eq!(store.list_items().len(), 2);
        assert_eq!(store.list_items()[0].id, first.id);
        assert_eq!(store.list_items()[0].updated_at, 3000);
    }

    #[test]
    fn enforces_ttl_and_lru_while_exempting_favorites() {
        let tmp = TempDir::new().unwrap();
        let mut store = ClipboardStore::open(tmp.path().to_path_buf());
        let src = SourceAppMeta::unknown();
        let now = 20 * 24 * 3_600_000u64;

        let old_fav = store
            .upsert_text("keep-me-forever".into(), &src, now - 10 * 24 * 3_600_000)
            .unwrap()
            .unwrap();
        store.toggle_favorite(&old_fav.id).unwrap();

        let _old_normal = store
            .upsert_text("expired-item".into(), &src, now - 10 * 24 * 3_600_000)
            .unwrap()
            .unwrap();
        let recent_normal = store
            .upsert_text("fresh-item".into(), &src, now - 1_000)
            .unwrap()
            .unwrap();

        let removed = store.enforce_policy("7d", 500, now).unwrap();
        assert_eq!(removed, 1);
        let ids: Vec<String> = store.list_items().into_iter().map(|i| i.id).collect();
        assert!(ids.contains(&old_fav.id));
        assert!(ids.contains(&recent_normal.id));
        assert_eq!(ids.len(), 2);

        // Clear without favorites preserves old_fav
        let cleared = store.clear_history(false).unwrap();
        assert_eq!(cleared, 1);
        assert_eq!(store.list_items().len(), 1);
        assert_eq!(store.list_items()[0].id, old_fav.id);

        // Clear including favorites removes everything
        let cleared_all = store.clear_history(true).unwrap();
        assert_eq!(cleared_all, 1);
        assert!(store.list_items().is_empty());
    }

    #[test]
    fn stores_image_with_thumbnail_extracts_accent_and_blocks_path_traversal() {
        let tmp = TempDir::new().unwrap();
        let mut store = ClipboardStore::open(tmp.path().to_path_buf());
        let icon_png = make_solid_png(32, 32, 7, 193, 96); // WeChat green
        let big_png = make_solid_png(800, 400, 37, 99, 235);
        let src = SourceAppMeta {
            app_id: "com.tencent.xinWeChat".into(),
            app_name: "微信".into(),
            icon_png: Some(icon_png),
            forced_color: None,
        };

        let item = store.upsert_image(&big_png, &src, 5000).unwrap().unwrap();
        assert_eq!(item.image_width, Some(800));
        assert_eq!(item.image_height, Some(400));
        assert_eq!(item.source_app_color, "#07C160");
        assert!(item.source_app_icon_rel_path.is_some());

        let thumb_path = store
            .resolve_asset_path(item.thumb_rel_path.as_deref().unwrap())
            .unwrap();
        let thumb_img = image::open(thumb_path).unwrap();
        assert_eq!(thumb_img.dimensions(), (420, 210));

        // Reject path traversal & disallowed directories
        assert!(store.resolve_asset_path("../index.json").is_err());
        assert!(store.resolve_asset_path("images/../../etc/passwd").is_err());
        assert!(store.resolve_asset_path("other/a.png").is_err());

        // Delete item cleans up image files
        let img_path = store
            .resolve_asset_path(item.image_rel_path.as_deref().unwrap())
            .unwrap();
        assert!(img_path.is_file());
        store.delete_item(&item.id).unwrap();
        assert!(!img_path.is_file());
    }

    #[test]
    fn skips_oversized_text_and_classifies_url_and_color() {
        let tmp = TempDir::new().unwrap();
        let mut store = ClipboardStore::open(tmp.path().to_path_buf());
        let src = SourceAppMeta::unknown();
        let huge = "a".repeat(MAX_CLIPBOARD_TEXT_BYTES + 1);
        assert!(store.upsert_text(huge, &src, 100).unwrap().is_none());

        assert_eq!(classify_text_sub_kind("https://example.com/a"), "url");
        assert_eq!(classify_text_sub_kind("#2563EB"), "color");
        assert_eq!(classify_text_sub_kind("rgb(10, 20, 30)"), "color");
        assert_eq!(classify_text_sub_kind("normal text"), "plain");
    }

    #[test]
    fn renames_item_normalizes_title_preserves_order_and_survives_dedup() {
        let tmp = TempDir::new().unwrap();
        let mut store = ClipboardStore::open(tmp.path().to_path_buf());
        let src = SourceAppMeta::anchor_screenshot();
        let png = make_solid_png(120, 80, 37, 99, 235);

        let img = store.upsert_image(&png, &src, 1000).unwrap().unwrap();
        let txt = store.upsert_text("later text".into(), &src, 2000).unwrap().unwrap();

        // Rename older image item -> persists to disk, does NOT alter updated_at order
        let renamed = store
            .rename_item(&img.id, Some("  报销收款码\n2026  ".into()))
            .unwrap();
        assert_eq!(renamed.title.as_deref(), Some("报销收款码 2026"));
        assert_eq!(renamed.updated_at, 1000);
        assert_eq!(store.list_items()[0].id, txt.id);

        // Reload from disk verifies persistence
        let mut reopened = ClipboardStore::open(tmp.path().to_path_buf());
        let loaded = reopened.get_item(&img.id).unwrap();
        assert_eq!(loaded.title.as_deref(), Some("报销收款码 2026"));

        // Re-copying the exact same image deduplicates to top AND preserves custom title!
        let bumped = reopened.upsert_image(&png, &src, 3000).unwrap().unwrap();
        assert_eq!(bumped.id, img.id);
        assert_eq!(bumped.title.as_deref(), Some("报销收款码 2026"));

        // Clearing title (whitespace/empty) resets to None (default type label)
        let cleared = reopened.rename_item(&img.id, Some("   ".into())).unwrap();
        assert_eq!(cleared.title, None);

        // Clamp overly long titles cleanly at Unicode char boundary (80 chars)
        let long_cn = "图".repeat(120);
        let clamped = reopened.rename_item(&img.id, Some(long_cn)).unwrap();
        assert_eq!(clamped.title.as_deref().unwrap().chars().count(), MAX_CLIPBOARD_TITLE_CHARS);
    }
}
