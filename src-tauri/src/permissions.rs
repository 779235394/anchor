use serde::{Deserialize, Serialize};
use tauri::AppHandle;
#[cfg(target_os = "macos")]
use tauri_plugin_opener::OpenerExt;

pub const ANCHOR_BUNDLE_ID: &str = "com.anchor.workbench";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MacosPermissionsStatus {
    pub platform: String,
    pub screen_recording: bool,
    pub accessibility: bool,
}

#[cfg(target_os = "macos")]
mod macos_tcc {
    use std::ffi::c_void;
    use std::ptr;

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn CGRequestScreenCaptureAccess() -> bool;
    }

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn AXIsProcessTrusted() -> bool;
        fn AXIsProcessTrustedWithOptions(options: *const c_void) -> bool;
        static kAXTrustedCheckOptionPrompt: *const c_void;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        static kCFBooleanTrue: *const c_void;
        static kCFTypeDictionaryKeyCallBacks: c_void;
        static kCFTypeDictionaryValueCallBacks: c_void;
        fn CFDictionaryCreate(
            allocator: *const c_void,
            keys: *const *const c_void,
            values: *const *const c_void,
            num_values: isize,
            key_callbacks: *const c_void,
            value_callbacks: *const c_void,
        ) -> *const c_void;
        fn CFRelease(cf: *const c_void);
    }

    pub fn preflight_screen_recording() -> bool {
        unsafe { CGPreflightScreenCaptureAccess() }
    }

    pub fn request_screen_recording() -> bool {
        unsafe { CGRequestScreenCaptureAccess() }
    }

    pub fn is_accessibility_trusted() -> bool {
        unsafe { AXIsProcessTrusted() }
    }

    pub fn request_accessibility_prompt() -> bool {
        unsafe {
            let keys = [kAXTrustedCheckOptionPrompt];
            let values = [kCFBooleanTrue];
            let dict = CFDictionaryCreate(
                ptr::null(),
                keys.as_ptr(),
                values.as_ptr(),
                1,
                &kCFTypeDictionaryKeyCallBacks as *const c_void,
                &kCFTypeDictionaryValueCallBacks as *const c_void,
            );
            if dict.is_null() {
                return AXIsProcessTrusted();
            }
            let trusted = AXIsProcessTrustedWithOptions(dict);
            CFRelease(dict);
            trusted
        }
    }
}

pub fn check_screen_recording_permission() -> bool {
    #[cfg(target_os = "macos")]
    {
        macos_tcc::preflight_screen_recording()
    }
    #[cfg(not(target_os = "macos"))]
    {
        true
    }
}

pub fn request_screen_recording_permission() -> bool {
    #[cfg(target_os = "macos")]
    {
        macos_tcc::request_screen_recording()
    }
    #[cfg(not(target_os = "macos"))]
    {
        true
    }
}

pub fn check_accessibility_permission() -> bool {
    #[cfg(target_os = "macos")]
    {
        macos_tcc::is_accessibility_trusted()
    }
    #[cfg(not(target_os = "macos"))]
    {
        true
    }
}

pub fn request_accessibility_permission() -> bool {
    #[cfg(target_os = "macos")]
    {
        macos_tcc::request_accessibility_prompt()
    }
    #[cfg(not(target_os = "macos"))]
    {
        true
    }
}

pub fn get_permissions_status() -> MacosPermissionsStatus {
    #[cfg(target_os = "macos")]
    {
        MacosPermissionsStatus {
            platform: "macos".to_string(),
            screen_recording: check_screen_recording_permission(),
            accessibility: check_accessibility_permission(),
        }
    }
    #[cfg(target_os = "windows")]
    {
        MacosPermissionsStatus {
            platform: "windows".to_string(),
            screen_recording: true,
            accessibility: true,
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        MacosPermissionsStatus {
            platform: "other".to_string(),
            screen_recording: true,
            accessibility: true,
        }
    }
}

pub fn tcc_services_for_reset_kind(kind: &str) -> Result<&'static [&'static str], String> {
    match kind {
        "screen" | "screenRecording" => Ok(&["ScreenCapture"]),
        "accessibility" => Ok(&["Accessibility"]),
        "all" => Ok(&["ScreenCapture", "Accessibility"]),
        other => Err(format!("Unknown permission kind: {other}")),
    }
}

/// Clears stale macOS TCC records (such as outdated ad-hoc `cdhash` requirements left behind
/// by previous app versions) via `/usr/bin/tccutil reset <Service> com.anchor.workbench`.
/// Toggling an existing switch OFF/ON in System Settings only flips `auth_value` without
/// refreshing `csreq`, whereas resetting removes the stale row so macOS writes a fresh entry.
pub fn reset_macos_permission(kind: &str) -> Result<(), String> {
    let services = tcc_services_for_reset_kind(kind)?;

    #[cfg(target_os = "macos")]
    {
        for service in services {
            let output = std::process::Command::new("/usr/bin/tccutil")
                .args(["reset", service, ANCHOR_BUNDLE_ID])
                .output()
                .map_err(|e| format!("无法执行 tccutil 重置 {service} 权限：{e}"))?;

            if !output.status.success() {
                let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
                let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
                let detail = if !stderr.is_empty() { stderr } else { stdout };
                return Err(format!(
                    "无法重置 macOS {service} 权限记录（可在系统设置中选中 Anchor 点「−」手动移除）：{detail}"
                ));
            }
        }
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = services;
        Ok(())
    }
}

pub fn open_privacy_settings(app: &AppHandle, kind: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let url = match kind {
            "screen" | "screenRecording" => {
                "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
            }
            "accessibility" => {
                "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
            }
            _ => "x-apple.systempreferences:com.apple.preference.security",
        };
        app.opener()
            .open_url(url.to_string(), None::<&str>)
            .map_err(|e| format!("无法打开系统隐私设置：{e}"))?;
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, kind);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tcc_reset_service_mapping_covers_supported_kinds() {
        assert_eq!(tcc_services_for_reset_kind("screen").unwrap(), &["ScreenCapture"]);
        assert_eq!(
            tcc_services_for_reset_kind("screenRecording").unwrap(),
            &["ScreenCapture"]
        );
        assert_eq!(
            tcc_services_for_reset_kind("accessibility").unwrap(),
            &["Accessibility"]
        );
        assert_eq!(
            tcc_services_for_reset_kind("all").unwrap(),
            &["ScreenCapture", "Accessibility"]
        );
        assert!(tcc_services_for_reset_kind("invalid").is_err());
    }
}
