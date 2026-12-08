#![cfg(target_os = "macos")]

use crate::ocr::{
    detect_primary_language, sort_lines_reading_order, OcrLine, OcrResult, PreparedOcrImage,
};
use objc2::AnyThread;
use objc2_foundation::{NSArray, NSData, NSDictionary, NSString};
use objc2_vision::{
    VNImageRequestHandler, VNRecognizeTextRequest, VNRequest, VNRequestTextRecognitionLevel,
};

/// 调用 macOS Vision 执行离线文字识别（外包 `@autoreleasepool` 防止后台线程 Objective-C 对象累积泄漏）
pub fn recognize_text(
    prepared: &PreparedOcrImage,
    preferred_lang: Option<&str>,
) -> Result<OcrResult, String> {
    objc2::rc::autoreleasepool(|_| recognize_text_inner(prepared, preferred_lang))
}

fn recognize_text_inner(
    prepared: &PreparedOcrImage,
    preferred_lang: Option<&str>,
) -> Result<OcrResult, String> {
    let png_bytes = prepared.to_png_bytes()?;
    let ns_data = NSData::with_bytes(&png_bytes);

    let request = VNRecognizeTextRequest::new();
    request.setRecognitionLevel(VNRequestTextRecognitionLevel::Accurate);
    request.setUsesLanguageCorrection(true);

    // On macOS 13+, `automaticallyDetectsLanguage = true` WITHOUT manually overriding
    // `recognitionLanguages` detects EN / ZH / JA / KO / EU simultaneously in the same image.
    // Manually pinning `zh-Hans` ahead of `ja-JP` biases Vision's CJK decoder and can drop Kana lines.
    let supports_auto = unsafe {
        objc2::msg_send![&request, respondsToSelector: objc2::sel!(setAutomaticallyDetectsLanguage:)]
    };

    if let Some(pref) = preferred_lang {
        let mapped = match pref {
            "zh-Hans" => "zh-Hans",
            "zh-Hant" => "zh-Hant",
            "ja" => "ja-JP",
            "ko" => "ko-KR",
            "de" => "de-DE",
            "fr" => "fr-FR",
            "es" => "es-ES",
            "ru" => "ru-RU",
            "en" => "en-US",
            other => other,
        };
        let ns_langs = [NSString::from_str(mapped), NSString::from_str("en-US")];
        let lang_array = NSArray::from_retained_slice(&ns_langs);
        request.setRecognitionLanguages(&lang_array);
    } else if supports_auto {
        request.setAutomaticallyDetectsLanguage(true);
    } else {
        let fallback = ["zh-Hans", "en-US", "zh-Hant", "ja-JP", "ko-KR"];
        let ns_langs: Vec<_> = fallback.iter().map(|s| NSString::from_str(s)).collect();
        let lang_array = NSArray::from_retained_slice(&ns_langs);
        request.setRecognitionLanguages(&lang_array);
    }

    let options = NSDictionary::new();
    let handler = VNImageRequestHandler::initWithData_options(
        VNImageRequestHandler::alloc(),
        &ns_data,
        &options,
    );

    let req_base: &VNRequest = &request;
    let requests = NSArray::from_slice(&[req_base]);
    handler
        .performRequests_error(&requests)
        .map_err(|e| format!("macOS Vision 文字识别失败：{e}"))?;

    let mut lines: Vec<OcrLine> = Vec::new();
    if let Some(observations) = request.results() {
        let count = observations.count();
        for i in 0..count {
            let obs = observations.objectAtIndex(i);
            let candidates = obs.topCandidates(1);
            if candidates.count() == 0 {
                continue;
            }
            let top = candidates.objectAtIndex(0);
            let text = top.string().to_string();
            let trimmed = text.trim();
            if trimmed.is_empty() {
                continue;
            }
            let confidence = top.confidence();
            let bbox = unsafe { obs.boundingBox() };

            // Apple Vision uses bottom-left normalized coordinates; flip Y to top-left origin.
            let nx = bbox.origin.x.clamp(0.0, 1.0);
            let nw = bbox.size.width.clamp(0.0, 1.0);
            let nh = bbox.size.height.clamp(0.0, 1.0);
            let ny = (1.0 - bbox.origin.y - nh).clamp(0.0, 1.0);

            let (x, y, width, height) = prepared.unmap_normalized_box(nx, ny, nw, nh);
            lines.push(OcrLine {
                text: trimmed.to_string(),
                x,
                y,
                width,
                height,
                confidence: Some(confidence),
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
        engine: "macos_vision".to_string(),
        missing_windows_ocr_lang: None,
    })
}
