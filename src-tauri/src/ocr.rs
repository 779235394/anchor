use crate::screenshot::{LogicalRect, ScreenshotRuntime};
use image::{imageops::FilterType, ImageBuffer, Rgba, RgbaImage};
use serde::{Deserialize, Serialize};
use std::io::Cursor;

#[cfg(target_os = "macos")]
use crate::ocr_macos;
#[cfg(target_os = "windows")]
use crate::ocr_win;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OcrLine {
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub confidence: Option<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrResult {
    pub lines: Vec<OcrLine>,
    pub full_text: String,
    pub detected_lang: String,
    pub engine: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub missing_windows_ocr_lang: Option<String>,
}

#[derive(Debug, Clone)]
pub struct PreparedOcrImage {
    pub rgba: Vec<u8>,
    pub width: u32,
    pub height: u32,
    /// Padding added on each side (in prepared image pixels)
    pub pad: u32,
    /// Content width before padding (in prepared image pixels)
    pub content_width: u32,
    /// Content height before padding (in prepared image pixels)
    pub content_height: u32,
}

impl PreparedOcrImage {
    #[allow(dead_code)]
    pub fn to_png_bytes(&self) -> Result<Vec<u8>, String> {
        let img: RgbaImage = ImageBuffer::from_raw(self.width, self.height, self.rgba.clone())
            .ok_or_else(|| "构造 OCR 图像缓冲失败".to_string())?;
        let mut buf = Cursor::new(Vec::new());
        img.write_to(&mut buf, image::ImageFormat::Png)
            .map_err(|e| format!("编码 OCR 图像失败：{e}"))?;
        Ok(buf.into_inner())
    }

    /// Maps a normalized `[0, 1]` bounding box (top-left origin) from the prepared (upscaled + padded)
    /// image back into the original selection's `[0, 1]` coordinate space.
    pub fn unmap_normalized_box(&self, nx: f64, ny: f64, nw: f64, nh: f64) -> (f64, f64, f64, f64) {
        let total_w = self.width.max(1) as f64;
        let total_h = self.height.max(1) as f64;
        let pad = self.pad as f64;
        let content_w = self.content_width.max(1) as f64;
        let content_h = self.content_height.max(1) as f64;

        let px_left = nx * total_w - pad;
        let px_top = ny * total_h - pad;
        let px_right = (nx + nw) * total_w - pad;
        let px_bottom = (ny + nh) * total_h - pad;

        let x1 = (px_left / content_w).clamp(0.0, 1.0);
        let y1 = (px_top / content_h).clamp(0.0, 1.0);
        let x2 = (px_right / content_w).clamp(x1, 1.0);
        let y2 = (px_bottom / content_h).clamp(y1, 1.0);

        (x1, y1, (x2 - x1).max(0.002), (y2 - y1).max(0.002))
    }
}

/// Enhances small or narrow screenshot regions (e.g. single-line UI tooltips or code errors)
/// with 2x upscaling and edge-averaged padding so OS OCR engines don't drop glyphs near edges.
pub fn prepare_image_for_ocr(rgba: Vec<u8>, width: u32, height: u32) -> Result<PreparedOcrImage, String> {
    if width == 0 || height == 0 || rgba.len() < (width as usize) * (height as usize) * 4 {
        return Err("无效的 OCR 图像像素".to_string());
    }
    let src: RgbaImage = ImageBuffer::from_raw(width, height, rgba)
        .ok_or_else(|| "构造裁剪图像失败".to_string())?;

    let needs_upscale = height < 80 || width < 120;
    let max_dim = width.max(height);
    let scale = if needs_upscale && max_dim <= 800 { 2u32 } else { 1u32 };

    let content_img = if scale > 1 {
        image::imageops::resize(
            &src,
            width * scale,
            height * scale,
            FilterType::Triangle,
        )
    } else {
        src
    };

    let content_w = content_img.width();
    let content_h = content_img.height();
    let pad: u32 = if needs_upscale { 16 } else { 8 };

    let border_rgba = average_border_color(&content_img);
    let out_w = content_w + pad * 2;
    let out_h = content_h + pad * 2;
    let mut padded = RgbaImage::from_pixel(out_w, out_h, border_rgba);
    image::imageops::overlay(&mut padded, &content_img, pad as i64, pad as i64);

    Ok(PreparedOcrImage {
        rgba: padded.into_raw(),
        width: out_w,
        height: out_h,
        pad,
        content_width: content_w,
        content_height: content_h,
    })
}

fn average_border_color(img: &RgbaImage) -> Rgba<u8> {
    let (w, h) = img.dimensions();
    if w == 0 || h == 0 {
        return Rgba([255, 255, 255, 255]);
    }
    let mut sum_r: u64 = 0;
    let mut sum_g: u64 = 0;
    let mut sum_b: u64 = 0;
    let mut count: u64 = 0;
    let step_x = (w / 32).max(1);
    let step_y = (h / 32).max(1);

    for x in (0..w).step_by(step_x as usize) {
        for &y in &[0, h - 1] {
            let p = img.get_pixel(x, y);
            sum_r += p[0] as u64;
            sum_g += p[1] as u64;
            sum_b += p[2] as u64;
            count += 1;
        }
    }
    for y in (0..h).step_by(step_y as usize) {
        for &x in &[0, w - 1] {
            let p = img.get_pixel(x, y);
            sum_r += p[0] as u64;
            sum_g += p[1] as u64;
            sum_b += p[2] as u64;
            count += 1;
        }
    }
    if count == 0 {
        return Rgba([255, 255, 255, 255]);
    }
    Rgba([
        (sum_r / count) as u8,
        (sum_g / count) as u8,
        (sum_b / count) as u8,
        255,
    ])
}

#[allow(dead_code)]
fn is_cjk_or_kana(c: char) -> bool {
    let cp = c as u32;
    (0x3040..=0x30FF).contains(&cp)
        || (0x3400..=0x4DBF).contains(&cp)
        || (0x4E00..=0x9FFF).contains(&cp)
        || (0xF900..=0xFAFF).contains(&cp)
}

#[allow(dead_code)]
fn is_cjk_punct(c: char) -> bool {
    matches!(
        c,
        '，' | '。'
            | '！'
            | '？'
            | '；'
            | '：'
            | '、'
            | '（'
            | '）'
            | '【'
            | '】'
            | '《'
            | '》'
            | '「'
            | '」'
            | '『'
            | '』'
            | '“'
            | '”'
            | '‘'
            | '’'
            | '—'
            | '…'
            | '·'
    )
}

/// Removes spurious spaces that Windows WinRT OCR inserts between CJK characters and punctuation,
/// while preserving spaces inside English / Latin / numeric sequences.
#[allow(dead_code)]
pub fn clean_windows_cjk_spaces(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out: Vec<char> = Vec::with_capacity(chars.len());
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if ch == ' ' || ch == '\t' {
            let prev = out.last().copied();
            let mut next_idx = i + 1;
            while next_idx < chars.len() && (chars[next_idx] == ' ' || chars[next_idx] == '\t') {
                next_idx += 1;
            }
            let next = chars.get(next_idx).copied();
            if let (Some(p), Some(n)) = (prev, next) {
                let prev_cjk = is_cjk_or_kana(p) || is_cjk_punct(p);
                let next_cjk = is_cjk_or_kana(n) || is_cjk_punct(n);
                if prev_cjk && next_cjk {
                    i = next_idx;
                    continue;
                }
                if out.last().copied() != Some(' ') {
                    out.push(' ');
                }
            }
            i = next_idx;
        } else {
            out.push(ch);
            i += 1;
        }
    }
    out.into_iter().collect::<String>().trim().to_string()
}

/// 统计拉丁字母文本中德/法/西语的特征变音符与高频功能词得分（与前端 `screenshotOcr.ts` 启发式对齐）
fn score_european_language_hints(text: &str) -> (usize, usize, usize) {
    let mut de_score = 0usize;
    let mut fr_score = 0usize;
    let mut es_score = 0usize;

    for ch in text.chars() {
        if matches!(ch, 'ä' | 'ö' | 'ü' | 'ß' | 'Ä' | 'Ö' | 'Ü') {
            de_score += 1;
        }
        if matches!(
            ch,
            'é' | 'è'
                | 'ê'
                | 'ë'
                | 'à'
                | 'â'
                | 'ç'
                | 'î'
                | 'ï'
                | 'ô'
                | 'ù'
                | 'û'
                | 'ü'
                | 'œ'
                | 'æ'
                | 'É'
                | 'È'
                | 'Ê'
                | 'Ë'
                | 'À'
                | 'Â'
                | 'Ç'
                | 'Î'
                | 'Ï'
                | 'Ô'
                | 'Ù'
                | 'Û'
                | 'Ü'
                | 'Œ'
                | 'Æ'
        ) {
            fr_score += 1;
        }
        if matches!(
            ch,
            'ñ' | 'á'
                | 'é'
                | 'í'
                | 'ó'
                | 'ú'
                | 'ü'
                | '¿'
                | '¡'
                | 'Ñ'
                | 'Á'
                | 'É'
                | 'Í'
                | 'Ó'
                | 'Ú'
                | 'Ü'
        ) {
            es_score += 1;
        }
    }

    for word in text.split(|c: char| !c.is_alphabetic() && !c.is_numeric() && c != '_') {
        if word.is_empty() {
            continue;
        }
        let lower = word.to_lowercase();
        if matches!(
            lower.as_str(),
            "der" | "die" | "das" | "und" | "ist" | "nicht" | "mit" | "für" | "ein" | "eine" | "werden"
        ) {
            de_score += 1;
        }
        if matches!(
            lower.as_str(),
            "les" | "des" | "est" | "pour" | "dans" | "avec" | "une" | "sur" | "pas" | "que"
        ) {
            fr_score += 1;
        }
        if matches!(
            lower.as_str(),
            "los" | "las" | "una" | "para" | "con" | "por" | "que" | "del" | "como" | "pero"
        ) {
            es_score += 1;
        }
    }

    (de_score, fr_score, es_score)
}

/// 基于字符集与欧语高频特征词判断 OCR 文本的主语种
pub fn detect_primary_language(text: &str) -> String {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return "en".to_string();
    }
    let mut kana = 0usize;
    let mut hangul = 0usize;
    let mut han = 0usize;
    let mut cyrillic = 0usize;
    let mut latin = 0usize;

    for ch in trimmed.chars() {
        let cp = ch as u32;
        if (0x3040..=0x30FF).contains(&cp) || (0xFF65..=0xFF9F).contains(&cp) {
            kana += 1;
        } else if (0xAC00..=0xD7AF).contains(&cp)
            || (0x1100..=0x11FF).contains(&cp)
            || (0x3130..=0x318F).contains(&cp)
        {
            hangul += 1;
        } else if (0x4E00..=0x9FFF).contains(&cp) || (0x3400..=0x4DBF).contains(&cp) {
            han += 1;
        } else if (0x0400..=0x04FF).contains(&cp) {
            cyrillic += 1;
        } else if ch.is_ascii_alphabetic() || (0x00C0..=0x024F).contains(&cp) {
            latin += 1;
        }
    }

    if kana >= 2 || (kana >= 1 && kana + han >= latin) {
        return "ja".to_string();
    }
    if hangul >= 2 && hangul >= han && (hangul as f64) >= (latin as f64) * 0.4 {
        return "ko".to_string();
    }
    if cyrillic >= 3 && cyrillic >= latin {
        return "ru".to_string();
    }
    if han >= 2 && (han as f64) >= (latin as f64) * 0.25 {
        const TRAD: &str = "繁體臺臺灣國學點這說為時會來對個們過後開關機業還從讓問經頭動實應該題無車書長東進發見氣結話給裡麼聽愛樂變處";
        const SIMP: &str = "简体国学点这说为时会来对个们过后开关机业还从让问经头动实应该题无车书长东进发见气结话给里么听爱乐变处";
        let trad_cnt = trimmed.chars().filter(|c| TRAD.contains(*c)).count();
        let simp_cnt = trimmed.chars().filter(|c| SIMP.contains(*c)).count();
        if trad_cnt >= 2 && trad_cnt > simp_cnt {
            return "zh-Hant".to_string();
        }
        return "zh-Hans".to_string();
    }

    let (de_score, fr_score, es_score) = score_european_language_hints(trimmed);
    let max_euro = de_score.max(fr_score).max(es_score);
    if max_euro >= 2 {
        if de_score == max_euro && de_score > fr_score && de_score > es_score {
            return "de".to_string();
        }
        if fr_score == max_euro && fr_score > de_score && fr_score > es_score {
            return "fr".to_string();
        }
        if es_score == max_euro && es_score > de_score && es_score > fr_score {
            return "es".to_string();
        }
    }
    "en".to_string()
}

/// 按阅读顺序（自上而下视觉行聚类，同行自左向右）稳定排序识别行；
/// 全程仅使用满足严格全序的比较器，彻底杜绝 Rust `driftsort` 违反严格弱序触发崩溃
pub fn sort_lines_reading_order(lines: &mut [OcrLine]) {
    if lines.len() <= 1 {
        return;
    }

    // 1. 先按中心纵坐标 `cy`（次键 `x`、`y`）执行严格全序排序
    lines.sort_by(|a, b| {
        let a_mid = a.y + a.height / 2.0;
        let b_mid = b.y + b.height / 2.0;
        a_mid
            .total_cmp(&b_mid)
            .then_with(|| a.x.total_cmp(&b.x))
            .then_with(|| a.y.total_cmp(&b.y))
    });

    // 2. 单遍扫描聚成视觉行桶，再对每个行桶内部按 `x` 严格升序排列
    let mut rows: Vec<Vec<OcrLine>> = Vec::new();
    let mut row_mids: Vec<f64> = Vec::new();
    let mut row_heights: Vec<f64> = Vec::new();

    for line in lines.iter().cloned() {
        let mid = line.y + line.height / 2.0;
        let line_h = line.height;
        let fits_last = match (row_mids.last(), row_heights.last()) {
            (Some(&last_mid), Some(&last_h)) => {
                let tol = last_h.min(line_h) * 0.45;
                (mid - last_mid).abs() <= tol
            }
            _ => false,
        };
        if fits_last {
            let last_row = rows.last_mut().unwrap();
            let count = last_row.len() as f64;
            last_row.push(line);
            if let Some(m) = row_mids.last_mut() {
                *m = (*m * count + mid) / (count + 1.0);
            }
            if let Some(h) = row_heights.last_mut() {
                *h = (*h * count + line_h) / (count + 1.0);
            }
        } else {
            row_mids.push(mid);
            row_heights.push(line_h);
            rows.push(vec![line]);
        }
    }

    let mut out_idx = 0usize;
    for mut row in rows {
        row.sort_by(|a, b| a.x.total_cmp(&b.x).then_with(|| a.y.total_cmp(&b.y)));
        for item in row {
            lines[out_idx] = item;
            out_idx += 1;
        }
    }
}

pub fn run_ocr_on_prepared(
    prepared: &PreparedOcrImage,
    preferred_lang: Option<&str>,
) -> Result<OcrResult, String> {
    #[cfg(target_os = "macos")]
    {
        ocr_macos::recognize_text(prepared, preferred_lang)
    }
    #[cfg(target_os = "windows")]
    {
        ocr_win::recognize_text(prepared, preferred_lang)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (prepared, preferred_lang);
        Err("当前操作系统暂不支持本地原生 OCR".to_string())
    }
}

pub fn ocr_screenshot_region_blocking(
    runtime: &ScreenshotRuntime,
    session_id: &str,
    rect: &LogicalRect,
    preferred_lang: Option<&str>,
) -> Result<OcrResult, String> {
    let (cropped_rgba, cw, ch) = runtime.crop_capture_region(session_id, rect)?;
    let prepared = prepare_image_for_ocr(cropped_rgba, cw, ch)?;
    run_ocr_on_prepared(&prepared, preferred_lang)
}

pub fn list_windows_ocr_languages() -> Vec<String> {
    #[cfg(target_os = "windows")]
    {
        ocr_win::available_ocr_languages()
    }
    #[cfg(not(target_os = "windows"))]
    {
        Vec::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::screenshot::crop_rgba_buffer;

    #[test]
    fn test_clean_windows_cjk_spaces() {
        assert_eq!(clean_windows_cjk_spaces("你 好 ， 世 界 ！"), "你好，世界！");
        assert_eq!(
            clean_windows_cjk_spaces("Hello World 中 文 识 别 2026"),
            "Hello World 中文识别 2026"
        );
        assert_eq!(clean_windows_cjk_spaces("日 本 語 テ ス ト"), "日本語テスト");
    }

    #[test]
    fn test_detect_primary_language() {
        assert_eq!(detect_primary_language("こんにちは世界"), "ja");
        assert_eq!(detect_primary_language("안녕하세요 테스트"), "ko");
        assert_eq!(detect_primary_language("这是简体中文测试"), "zh-Hans");
        assert_eq!(detect_primary_language("這是繁體中文臺灣測試"), "zh-Hant");
        assert_eq!(detect_primary_language("Hello Anchor workbench"), "en");
    }

    #[test]
    fn test_small_image_upscale_and_coordinate_unmap() {
        let rgba = vec![240u8; 60 * 30 * 4];
        let prepared = prepare_image_for_ocr(rgba, 60, 30).unwrap();
        assert_eq!(prepared.content_width, 120);
        assert_eq!(prepared.content_height, 60);
        assert_eq!(prepared.pad, 16);
        assert_eq!(prepared.width, 152);
        assert_eq!(prepared.height, 92);

        // Box spanning the exact original content inside the padded image should unmap to [0,0,1,1]
        let nx = 16.0 / 152.0;
        let ny = 16.0 / 92.0;
        let nw = 120.0 / 152.0;
        let nh = 60.0 / 92.0;
        let (x, y, w, h) = prepared.unmap_normalized_box(nx, ny, nw, nh);
        assert!(x.abs() < 1e-6);
        assert!(y.abs() < 1e-6);
        assert!((w - 1.0).abs() < 1e-6);
        assert!((h - 1.0).abs() < 1e-6);
    }

    #[test]
    fn test_crop_rgba_buffer_hidpi() {
        // 200x100 physical frame for 100x50 logical screen (2x Retina)
        let mut frame = vec![0u8; 200 * 100 * 4];
        // Mark pixel (40, 20) as bright red
        let idx = (20 * 200 + 40) * 4;
        frame[idx] = 255;
        frame[idx + 3] = 255;

        let rect = LogicalRect {
            x: 20.0,
            y: 10.0,
            width: 30.0,
            height: 20.0,
        };
        let (cropped, cw, ch) = crop_rgba_buffer(&frame, 200, 100, 100.0, 50.0, &rect).unwrap();
        assert_eq!((cw, ch), (60, 40));
        assert_eq!(&cropped[0..4], &[255, 0, 0, 255]);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn test_macos_vision_ocr_pipeline_smoke() {
        let rgba = vec![255u8; 160 * 60 * 4];
        let prepared = prepare_image_for_ocr(rgba, 160, 60).unwrap();
        let res = run_ocr_on_prepared(&prepared, None).expect("Vision OCR should succeed");
        assert_eq!(res.engine, "macos_vision");
    }
}
