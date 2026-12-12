#![cfg(target_os = "macos")]

use crate::ocr::{
    detect_primary_language, sort_lines_reading_order, OcrLine, OcrResult, PreparedOcrImage,
};
use objc2::rc::Retained;
use objc2::AnyThread;
use objc2_foundation::{NSArray, NSDictionary, NSString};
use objc2_vision::{
    VNImageRequestHandler, VNRecognizeTextRequest, VNRequest, VNRequestTextRecognitionLevel,
};
use std::ffi::c_void;
use std::ptr;

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFRelease(cf: *const c_void);
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGColorSpaceCreateDeviceRGB() -> *const c_void;
    fn CGDataProviderCreateWithData(
        info: *mut c_void,
        data: *const c_void,
        size: usize,
        release_data: Option<extern "C" fn(*mut c_void, *const c_void, usize)>,
    ) -> *const c_void;
    fn CGImageCreate(
        width: usize,
        height: usize,
        bits_per_component: usize,
        bits_per_pixel: usize,
        bytes_per_row: usize,
        space: *const c_void,
        bitmap_info: u32,
        provider: *const c_void,
        decode: *const f64,
        should_interpolate: bool,
        intent: i32,
    ) -> *const c_void;
}

/// CoreGraphics RGBA8 非预乘位图格式标志（`kCGBitmapByteOrder32Big | kCGImageAlphaLast`）
const K_CG_BITMAP_INFO_RGBA8: u32 = (4 << 12) | 3;

/// 自动释放 CoreGraphics / CoreFoundation 对象的 RAII 守卫
struct CfGuard(*const c_void);

impl Drop for CfGuard {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                CFRelease(self.0);
            }
        }
    }
}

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
    let expected_len = (prepared.width as usize)
        .saturating_mul(prepared.height as usize)
        .saturating_mul(4);
    if prepared.width == 0 || prepared.height == 0 || prepared.rgba.len() < expected_len {
        return Err("无效的 OCR 图像像素缓冲".to_string());
    }

    // 直接基于 RGBA 像素切片构造零 PNG 编解码开销的 CGImageRef，确保在 `performRequests` 结束后按逆序安全释放
    let color_space = unsafe { CGColorSpaceCreateDeviceRGB() };
    if color_space.is_null() {
        return Err("创建 CoreGraphics 色彩空间失败".to_string());
    }
    let _space_guard = CfGuard(color_space);

    let provider = unsafe {
        CGDataProviderCreateWithData(
            ptr::null_mut(),
            prepared.rgba.as_ptr().cast::<c_void>(),
            expected_len,
            None,
        )
    };
    if provider.is_null() {
        return Err("创建 CoreGraphics 像素数据源失败".to_string());
    }
    let _provider_guard = CfGuard(provider);

    let cg_image = unsafe {
        CGImageCreate(
            prepared.width as usize,
            prepared.height as usize,
            8,
            32,
            (prepared.width as usize) * 4,
            color_space,
            K_CG_BITMAP_INFO_RGBA8,
            provider,
            ptr::null(),
            false,
            0,
        )
    };
    if cg_image.is_null() {
        return Err("构造 CoreGraphics CGImage 失败".to_string());
    }
    let _image_guard = CfGuard(cg_image);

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

    let options = NSDictionary::<NSString, objc2::runtime::AnyObject>::new();
    let handler: Retained<VNImageRequestHandler> = unsafe {
        objc2::msg_send![
            VNImageRequestHandler::alloc(),
            initWithCGImage: cg_image,
            options: &*options
        ]
    };

    let req_base: &VNRequest = &request;
    let requests = NSArray::from_slice(&[req_base]);
    let perform_res = handler.performRequests_error(&requests);
    // 先显式释放引用了 `cg_image` 的 Vision 处理器，再让 RAII 守卫释放 CGImage / Provider，保证像素切片生命周期严格合法
    drop(handler);
    perform_res.map_err(|e| format!("macOS Vision 文字识别失败：{e}"))?;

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
