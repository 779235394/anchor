use std::env;
use std::path::PathBuf;
use std::process::Command;

fn main() {
    #[cfg(target_os = "macos")]
    compile_macos_translate_bridge();

    tauri_build::build()
}

#[cfg(target_os = "macos")]
fn compile_macos_translate_bridge() {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }

    let swift_src = PathBuf::from("swift/AnchorTranslateBridge.swift");
    println!("cargo:rerun-if-changed={}", swift_src.display());

    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR not set"));
    let lib_path = out_dir.join("libanchor_mac_translate.a");

    let arch = env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_else(|_| "aarch64".to_string());
    let target_triple = match arch.as_str() {
        "x86_64" => "x86_64-apple-macos13.0",
        _ => "arm64-apple-macos13.0",
    };

    let sdk_output = Command::new("xcrun")
        .args(["--show-sdk-path"])
        .output()
        .expect("failed to query macOS SDK path via xcrun");
    let sdk_path = String::from_utf8_lossy(&sdk_output.stdout).trim().to_string();

    let status = Command::new("xcrun")
        .args([
            "swiftc",
            "-target",
            target_triple,
            "-sdk",
            &sdk_path,
            "-O",
            "-parse-as-library",
            "-emit-library",
            "-static",
            "-o",
            lib_path.to_str().expect("invalid utf-8 lib path"),
            swift_src.to_str().expect("invalid utf-8 swift source path"),
        ])
        .status()
        .expect("failed to execute swiftc for AnchorTranslateBridge.swift");

    if !status.success() {
        panic!("swiftc failed compiling AnchorTranslateBridge.swift for {target_triple}");
    }

    println!("cargo:rustc-link-search=native={}", out_dir.display());
    println!("cargo:rustc-link-lib=static=anchor_mac_translate");
    println!("cargo:rustc-link-arg=-Wl,-weak_framework,Translation");
    println!("cargo:rustc-link-lib=framework=SwiftUI");
    println!("cargo:rustc-link-lib=framework=AppKit");
    println!("cargo:rustc-link-lib=framework=Foundation");
    println!("cargo:rustc-link-search=native=/usr/lib/swift");
    if !sdk_path.is_empty() {
        println!("cargo:rustc-link-search=native={sdk_path}/usr/lib/swift");
    }
    println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
}
