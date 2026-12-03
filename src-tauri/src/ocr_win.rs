#![cfg(target_os = "windows")]

use crate::ocr::{
    clean_windows_cjk_spaces, detect_primary_language, sort_lines_reading_order, OcrLine,
    OcrResult, PreparedOcrImage,
};
use windows::core::HSTRING;
use windows::Globalization::Language;
use windows::Graphics::Imaging::{BitmapAlphaMode, BitmapPixelFormat, SoftwareBitmap};
use windows::Media::Ocr::OcrEngine;
use windows::Security::Cryptography::CryptographicBuffer;

pub fn available_ocr_languages() -> Vec<String> {
    let mut out = Vec::new();
    if let Ok(langs) = OcrEngine::AvailableRecognizerLanguages() {
        for lang in langs {
            if let Ok(tag) = lang.LanguageTag() {
                out.push(tag.to_string());
            }
        }
    }
    out
}

fn find_matching_language(preferred: &str) -> Option<Language> {
    let pref_lower = preferred.to_ascii_lowercase();
    let langs = OcrEngine::AvailableRecognizerLanguages().ok()?;
    for lang in langs {
        if let Ok(tag) = lang.LanguageTag() {
            let tag_str = tag.to_string().to_ascii_lowercase();
            if tag_str == pref_lower
                || tag_str.starts_with(&format!("{pref_lower}-"))
                || (pref_lower == "zh-hans" && (tag_str.starts_with("zh-hans") || tag_str == "zh-cn"))
                || (pref_lower == "zh-hant" && (tag_str.starts_with("zh-hant") || tag_str == "zh-tw" || tag_str == "zh-hk"))
            {
                return Some(lang);
            }
        }
    }
    None
}

pub fn recognize_text(
    prepared: &PreparedOcrImage,
    preferred_lang: Option<&str>,
) -> Result<OcrResult, String> {
    let mut missing_windows_ocr_lang: Option<String> = None;

    let engine = if let Some(pref) = preferred_lang {
        if let Some(lang) = find_matching_language(pref) {
            OcrEngine::TryCreateFromLanguage(&lang)
                .map_err(|e| format!("初始化 Windows OCR 引擎（{pref}）失败：{e}"))?
        } else {
            missing_windows_ocr_lang = Some(pref.to_string());
            OcrEngine::TryCreateFromUserProfileLanguages()
                .map_err(|e| format!("初始化 Windows 默认 OCR 引擎失败（请检查系统已安装语言包）：{e}"))?
        }
    } else if let Some(zh_lang) = find_matching_language("zh-Hans") {
        // zh-Hans WinRT OCR handles both Simplified Chinese and English well out of the box
        OcrEngine::TryCreateFromLanguage(&zh_lang)
            .or_else(|_| OcrEngine::TryCreateFromUserProfileLanguages())
            .map_err(|e| format!("初始化 Windows OCR 引擎失败：{e}"))?
    } else {
        OcrEngine::TryCreateFromUserProfileLanguages()
            .map_err(|e| format!("初始化 Windows 默认 OCR 引擎失败（请检查系统已安装语言包）：{e}"))?
    };

    let ibuf = CryptographicBuffer::CreateFromByteArray(&prepared.rgba)
        .map_err(|e| format!("创建 WinRT 图像缓冲失败：{e}"))?;
    let bitmap = SoftwareBitmap::CreateCopyFromBuffer(
        &ibuf,
        BitmapPixelFormat::Rgba8,
        prepared.width as i32,
        prepared.height as i32,
    )
    .map_err(|e| format!("构造 SoftwareBitmap 失败：{e}"))?;

    // Ensure compatible Premultiplied / Rgba8 format if needed
    let bitmap = SoftwareBitmap::ConvertWithAlpha(
        &bitmap,
        BitmapPixelFormat::Bgra8,
        BitmapAlphaMode::Premultiplied,
    )
    .unwrap_or(bitmap);

    let ocr_res = engine
        .RecognizeAsync(&bitmap)
        .map_err(|e| format!("调用 Windows OCR 失败：{e}"))?
        .join()
        .map_err(|e| format!("等待 Windows OCR 结果失败：{e}"))?;

    let total_w = prepared.width.max(1) as f64;
    let total_h = prepared.height.max(1) as f64;
    let mut lines: Vec<OcrLine> = Vec::new();

    if let Ok(ocr_lines) = ocr_res.Lines() {
        for line in ocr_lines {
            let raw_text = line
                .Text()
                .map(|s: HSTRING| s.to_string())
                .unwrap_or_default();
            let cleaned = clean_windows_cjk_spaces(&raw_text);
            if cleaned.is_empty() {
                continue;
            }
            let mut min_x = f64::INFINITY;
            let mut min_y = f64::INFINITY;
            let mut max_x = 0.0f64;
            let mut max_y = 0.0f64;
            if let Ok(words) = line.Words() {
                for word in words {
                    if let Ok(r) = word.BoundingRect() {
                        min_x = min_x.min(r.X as f64);
                        min_y = min_y.min(r.Y as f64);
                        max_x = max_x.max((r.X + r.Width) as f64);
                        max_y = max_y.max((r.Y + r.Height) as f64);
                    }
                }
            }
            if !min_x.is_finite() || max_x <= min_x || max_y <= min_y {
                continue;
            }
            let nx = (min_x / total_w).clamp(0.0, 1.0);
            let ny = (min_y / total_h).clamp(0.0, 1.0);
            let nw = ((max_x - min_x) / total_w).clamp(0.0, 1.0);
            let nh = ((max_y - min_y) / total_h).clamp(0.0, 1.0);
            let (x, y, width, height) = prepared.unmap_normalized_box(nx, ny, nw, nh);
            lines.push(OcrLine {
                text: cleaned,
                x,
                y,
                width,
                height,
                confidence: None,
            });
        }
    }

    sort_lines_reading_order(&mut lines);
    let full_text = lines
        .iter()
        .map(|l| l.text.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    let detected_lang = detect_primary_language(&full_text);

    Ok(OcrResult {
        lines,
        full_text,
        detected_lang,
        engine: "windows_ocr".to_string(),
        missing_windows_ocr_lang,
    })
}
