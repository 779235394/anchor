use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

pub const SUPPORTED_LANGS: [&str; 9] = [
    "zh-Hans", "en", "ja", "ko", "zh-Hant", "de", "fr", "es", "ru",
];

const MOZILLA_WASM_RECORDS_URL: &str =
    "https://firefox.settings.services.mozilla.com/v1/buckets/main/collections/translations-wasm/records";
const MOZILLA_MODELS_V2_URL: &str =
    "https://firefox.settings.services.mozilla.com/v1/buckets/main/collections/translations-models-v2/records";
const MOZILLA_ATTACHMENT_BASE_URL: &str =
    "https://firefox-settings-attachments.cdn.mozilla.net/";

#[cfg(target_os = "macos")]
mod macos_ffi {
    use std::ffi::{CStr, CString};
    use std::os::raw::c_char;

    extern "C" {
        fn anchor_mac_translate_is_available() -> bool;
        fn anchor_mac_translate_statuses_json(langs_json: *const c_char) -> *mut c_char;
        fn anchor_mac_translate_batch_json(
            src: *const c_char,
            tgt: *const c_char,
            texts_json: *const c_char,
            all_langs_json: *const c_char,
        ) -> *mut c_char;
        fn anchor_mac_translate_request_download_json(
            src: *const c_char,
            tgt: *const c_char,
        ) -> *mut c_char;
        fn anchor_mac_translate_free_string(ptr: *mut c_char);
    }

    pub fn is_available() -> bool {
        unsafe { anchor_mac_translate_is_available() }
    }

    fn take_owned_c_string(ptr: *mut c_char) -> String {
        if ptr.is_null() {
            return String::new();
        }
        let s = unsafe { CStr::from_ptr(ptr) }
            .to_string_lossy()
            .into_owned();
        unsafe { anchor_mac_translate_free_string(ptr) };
        s
    }

    pub fn query_statuses_json(langs_json: &str) -> Result<String, String> {
        let c_langs = CString::new(langs_json).map_err(|e| format!("参数含非法字符：{e}"))?;
        let raw = unsafe { anchor_mac_translate_statuses_json(c_langs.as_ptr()) };
        Ok(take_owned_c_string(raw))
    }

    pub fn translate_batch_json(
        src: &str,
        tgt: &str,
        texts_json: &str,
        all_langs_json: &str,
    ) -> Result<String, String> {
        let c_src = CString::new(src).map_err(|e| format!("源语言非法：{e}"))?;
        let c_tgt = CString::new(tgt).map_err(|e| format!("目标语言非法：{e}"))?;
        let c_texts = CString::new(texts_json).map_err(|e| format!("待译文本含空字节：{e}"))?;
        let c_all = CString::new(all_langs_json).map_err(|e| format!("语种表非法：{e}"))?;
        let raw = unsafe {
            anchor_mac_translate_batch_json(
                c_src.as_ptr(),
                c_tgt.as_ptr(),
                c_texts.as_ptr(),
                c_all.as_ptr(),
            )
        };
        Ok(take_owned_c_string(raw))
    }

    pub fn request_download_json(src: &str, tgt: &str) -> Result<String, String> {
        let c_src = CString::new(src).map_err(|e| format!("源语言非法：{e}"))?;
        let c_tgt = CString::new(tgt).map_err(|e| format!("目标语言非法：{e}"))?;
        let raw = unsafe { anchor_mac_translate_request_download_json(c_src.as_ptr(), c_tgt.as_ptr()) };
        Ok(take_owned_c_string(raw))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslationEngineInfo {
    pub engine: String,
    pub cache_dir: String,
    pub windows_ocr_languages: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslationLangPackStatus {
    pub lang: String,
    pub installed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_pivot_hub: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub download_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disk_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub downloading: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<u8>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeTranslateResult {
    pub ok: bool,
    pub translations: Vec<String>,
    pub missing_langs: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MacosDownloadResult {
    pub ok: bool,
    pub cancelled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslationDownloadProgress {
    pub lang: String,
    pub phase: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalModelDirectionFiles {
    pub source_lang: String,
    pub target_lang: String,
    pub model_name: String,
    pub model_rel_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lex_rel_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vocab_rel_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub src_vocab_rel_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trg_vocab_rel_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalTranslationRoutePayload {
    pub wasm_rel_path: String,
    pub steps: Vec<LocalModelDirectionFiles>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalRouteCheckResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub route: Option<LocalTranslationRoutePayload>,
    pub missing_langs: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InstalledLangPack {
    lang: String,
    disk_bytes: u64,
    directions: Vec<LocalModelDirectionFiles>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct LocalTranslateManifest {
    version: u32,
    wasm_rel_path: Option<String>,
    wasm_hash: Option<String>,
    packs: HashMap<String, InstalledLangPack>,
}

#[derive(Debug, Clone, Deserialize)]
struct MozillaRecordsEnvelope<T> {
    data: Vec<T>,
}

#[derive(Debug, Clone, Deserialize)]
struct MozillaAttachment {
    hash: String,
    size: u64,
    filename: String,
    location: String,
    #[serde(default)]
    mimetype: String,
}

#[derive(Debug, Clone, Deserialize)]
struct MozillaWasmRecord {
    name: String,
    version: String,
    attachment: MozillaAttachment,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MozillaModelRecord {
    name: String,
    version: String,
    file_type: String,
    #[serde(default)]
    architecture: String,
    #[serde(default)]
    source_language: String,
    #[serde(default)]
    target_language: String,
    #[serde(default)]
    decompressed_hash: Option<String>,
    attachment: MozillaAttachment,
}

#[derive(Debug, Clone)]
struct RemoteCatalogCache {
    fetched_at: Instant,
    wasm: MozillaWasmRecord,
    models: Vec<MozillaModelRecord>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NativeStatusesPayload {
    installed_langs: Vec<String>,
    #[allow(dead_code)]
    supported_langs: Vec<String>,
}

pub fn is_supported_lang(code: &str) -> bool {
    SUPPORTED_LANGS.contains(&code)
}

fn approx_pack_bytes(lang: &str) -> (u64, u64) {
    match lang {
        "en" => (0, 0),
        "zh-Hans" => (72_400_000, 106_500_000),
        "zh-Hant" => (71_600_000, 101_300_000),
        "ja" => (70_800_000, 104_400_000),
        "ko" => (71_700_000, 105_900_000),
        "de" => (48_400_000, 74_000_000),
        "fr" => (49_600_000, 73_900_000),
        "es" => (49_200_000, 73_600_000),
        "ru" => (46_500_000, 72_200_000),
        _ => (60_000_000, 90_000_000),
    }
}

fn compare_semver_str(a: &str, b: &str) -> std::cmp::Ordering {
    let parse = |s: &str| -> Vec<u32> {
        s.split('.')
            .map(|p| {
                p.chars()
                    .take_while(|c| c.is_ascii_digit())
                    .collect::<String>()
                    .parse::<u32>()
                    .unwrap_or(0)
            })
            .collect()
    };
    parse(a).cmp(&parse(b))
}

fn select_direction_records<'a>(
    all: &'a [MozillaModelRecord],
    src: &str,
    tgt: &str,
) -> Vec<&'a MozillaModelRecord> {
    let matching: Vec<&MozillaModelRecord> = all
        .iter()
        .filter(|r| r.source_language == src && r.target_language == tgt)
        .collect();
    if matching.is_empty() {
        return Vec::new();
    }

    let chosen_arch = if matching.iter().any(|r| r.architecture == "base-memory") {
        "base-memory"
    } else if matching.iter().any(|r| r.architecture == "base") {
        "base"
    } else {
        matching[0].architecture.as_str()
    };

    let mut by_type: HashMap<&str, &MozillaModelRecord> = HashMap::new();
    for rec in matching.into_iter().filter(|r| r.architecture == chosen_arch) {
        let replace = match by_type.get(rec.file_type.as_str()) {
            None => true,
            Some(existing) => {
                compare_semver_str(&rec.version, &existing.version) == std::cmp::Ordering::Greater
            }
        };
        if replace {
            by_type.insert(rec.file_type.as_str(), rec);
        }
    }
    let mut out: Vec<&MozillaModelRecord> = by_type.into_values().collect();
    out.sort_by(|a, b| a.file_type.cmp(&b.file_type));
    out
}

/// 异步等待取消监听通道变为 `true`（返回前立即释放 `watch::Ref` 守卫，保证异步状态机严格满足 `Send`）
async fn wait_until_cancelled(rx: &mut tokio::sync::watch::Receiver<bool>) {
    let _ = rx.wait_for(|&cancelled| cancelled).await;
}

/// 语言包临时目录作用域清理守卫：在任何错误或取消早退分支自动删除 `<lang>.tmp`，仅落盘重命名成功后解除
struct TempDirCleanupGuard {
    path: Option<PathBuf>,
}

impl TempDirCleanupGuard {
    /// 创建绑定临时目录路径的自动清理守卫
    fn new(path: PathBuf) -> Self {
        Self { path: Some(path) }
    }

    /// 在目录成功原子落盘后解除清理守卫
    fn disarm(&mut self) {
        self.path = None;
    }
}

impl Drop for TempDirCleanupGuard {
    /// 离开作用域时若守卫尚未解除，自动清理未落盘的临时语言包目录
    fn drop(&mut self) {
        if let Some(dir) = self.path.take() {
            if dir.exists() {
                let _ = fs::remove_dir_all(dir);
            }
        }
    }
}

pub struct TranslateRuntime {
    cache_dir: PathBuf,
    manifest: Mutex<LocalTranslateManifest>,
    remote_cache: Mutex<Option<RemoteCatalogCache>>,
    /// 进行中的下载状态表：保存取消标志、带状态广播通道（永不丢唤醒）与当前进度百分比
    active_downloads: Mutex<HashMap<String, (Arc<AtomicBool>, tokio::sync::watch::Sender<bool>, u8)>>,
    /// 语种级异步互斥锁：串行化同一语种的下载与删除操作，杜绝下载中删包竞争
    pack_locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    /// 共享 WASM 运行时下载互斥锁：防止并发下载多个语种时同时踩踏临时 WASM 文件
    wasm_lock: Arc<tokio::sync::Mutex<()>>,
}

impl TranslateRuntime {
    pub fn new(cache_dir: PathBuf) -> Arc<Self> {
        let _ = fs::create_dir_all(&cache_dir);
        let manifest = Self::load_manifest(&cache_dir);
        Arc::new(Self {
            cache_dir,
            manifest: Mutex::new(manifest),
            remote_cache: Mutex::new(None),
            active_downloads: Mutex::new(HashMap::new()),
            pack_locks: Mutex::new(HashMap::new()),
            wasm_lock: Arc::new(tokio::sync::Mutex::new(())),
        })
    }

    /// 获取或创建指定语种对应的异步互斥锁
    fn lang_lock(&self, lang: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut locks = self.pack_locks.lock().unwrap();
        locks
            .entry(lang.to_string())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    }

    fn manifest_path(cache_dir: &Path) -> PathBuf {
        cache_dir.join("manifest.json")
    }

    fn load_manifest(cache_dir: &Path) -> LocalTranslateManifest {
        let path = Self::manifest_path(cache_dir);
        if let Ok(raw) = fs::read_to_string(&path) {
            if let Ok(parsed) = serde_json::from_str::<LocalTranslateManifest>(&raw) {
                return parsed;
            }
        }
        LocalTranslateManifest {
            version: 1,
            wasm_rel_path: None,
            wasm_hash: None,
            packs: HashMap::new(),
        }
    }

    fn save_manifest(&self, manifest: &LocalTranslateManifest) -> Result<(), String> {
        fs::create_dir_all(&self.cache_dir)
            .map_err(|e| format!("创建翻译缓存目录失败：{e}"))?;
        let path = Self::manifest_path(&self.cache_dir);
        let tmp = self.cache_dir.join("manifest.json.tmp");
        let bytes = serde_json::to_vec_pretty(manifest)
            .map_err(|e| format!("序列化翻译语言包清单失败：{e}"))?;
        fs::write(&tmp, &bytes).map_err(|e| format!("写入翻译清单临时文件失败：{e}"))?;
        if path.exists() {
            let _ = fs::remove_file(&path);
        }
        fs::rename(&tmp, &path).map_err(|e| format!("原子落盘翻译清单失败：{e}"))?;
        Ok(())
    }

    pub fn is_macos_native_active(&self) -> bool {
        #[cfg(target_os = "macos")]
        {
            macos_ffi::is_available()
        }
        #[cfg(not(target_os = "macos"))]
        {
            false
        }
    }

    pub fn engine_info(&self) -> TranslationEngineInfo {
        let engine = if self.is_macos_native_active() {
            "macos_native"
        } else {
            "local_bergamot"
        };
        TranslationEngineInfo {
            engine: engine.to_string(),
            cache_dir: self.cache_dir.to_string_lossy().to_string(),
            windows_ocr_languages: crate::ocr::list_windows_ocr_languages(),
        }
    }

    fn verify_pack_files_present(&self, pack: &InstalledLangPack) -> bool {
        if pack.directions.len() < 2 {
            return false;
        }
        for dir in &pack.directions {
            if !self.cache_dir.join(&dir.model_rel_path).is_file() {
                return false;
            }
            let has_vocab = dir
                .vocab_rel_path
                .as_ref()
                .map(|p| self.cache_dir.join(p).is_file())
                .unwrap_or(false)
                || (dir
                    .src_vocab_rel_path
                    .as_ref()
                    .map(|p| self.cache_dir.join(p).is_file())
                    .unwrap_or(false)
                    && dir
                        .trg_vocab_rel_path
                        .as_ref()
                        .map(|p| self.cache_dir.join(p).is_file())
                        .unwrap_or(false));
            if !has_vocab {
                return false;
            }
        }
        true
    }

    fn verify_wasm_present(&self, manifest: &LocalTranslateManifest) -> Option<String> {
        let rel = manifest.wasm_rel_path.as_ref()?;
        if self.cache_dir.join(rel).is_file() {
            Some(rel.clone())
        } else {
            None
        }
    }

    pub fn list_lang_packs(&self) -> Vec<TranslationLangPackStatus> {
        if self.is_macos_native_active() {
            #[cfg(target_os = "macos")]
            {
                let langs_json = serde_json::to_string(&SUPPORTED_LANGS).unwrap_or_default();
                let installed_set: std::collections::HashSet<String> =
                    macos_ffi::query_statuses_json(&langs_json)
                        .ok()
                        .and_then(|s| serde_json::from_str::<NativeStatusesPayload>(&s).ok())
                        .map(|p| p.installed_langs.into_iter().collect())
                        .unwrap_or_default();

                return SUPPORTED_LANGS
                    .iter()
                    .map(|&code| TranslationLangPackStatus {
                        lang: code.to_string(),
                        installed: installed_set.contains(code),
                        is_pivot_hub: None,
                        download_bytes: None,
                        disk_bytes: None,
                        downloading: None,
                        progress: None,
                    })
                    .collect();
            }
        }

        let manifest = self.manifest.lock().unwrap().clone();
        let active = self.active_downloads.lock().unwrap();
        let wasm_ready = self.verify_wasm_present(&manifest).is_some();

        SUPPORTED_LANGS
            .iter()
            .map(|&code| {
                if code == "en" {
                    return TranslationLangPackStatus {
                        lang: "en".to_string(),
                        installed: true,
                        is_pivot_hub: Some(true),
                        download_bytes: Some(0),
                        disk_bytes: Some(0),
                        downloading: Some(false),
                        progress: None,
                    };
                }
                let installed_pack = manifest
                    .packs
                    .get(code)
                    .filter(|p| wasm_ready && self.verify_pack_files_present(p));
                let (approx_dl, approx_disk) = approx_pack_bytes(code);
                let dl_state = active.get(code);

                TranslationLangPackStatus {
                    lang: code.to_string(),
                    installed: installed_pack.is_some(),
                    is_pivot_hub: Some(false),
                    download_bytes: Some(approx_dl),
                    disk_bytes: Some(installed_pack.map(|p| p.disk_bytes).unwrap_or(approx_disk)),
                    downloading: Some(dl_state.is_some()),
                    progress: dl_state.map(|(_, _, pct)| *pct),
                }
            })
            .collect()
    }

    pub fn translate_texts_native(
        &self,
        source_lang: &str,
        target_lang: &str,
        texts: &[String],
    ) -> Result<NativeTranslateResult, String> {
        if !is_supported_lang(source_lang) || !is_supported_lang(target_lang) {
            return Err("暂不支持所选语言".to_string());
        }
        if source_lang == target_lang {
            return Ok(NativeTranslateResult {
                ok: true,
                translations: texts.to_vec(),
                missing_langs: Vec::new(),
                error: None,
            });
        }

        #[cfg(target_os = "macos")]
        {
            if self.is_macos_native_active() {
                let texts_json = serde_json::to_string(texts)
                    .map_err(|e| format!("序列化待翻译文本失败：{e}"))?;
                let all_json = serde_json::to_string(&SUPPORTED_LANGS)
                    .map_err(|e| format!("序列化语种表失败：{e}"))?;
                let raw = macos_ffi::translate_batch_json(
                    source_lang,
                    target_lang,
                    &texts_json,
                    &all_json,
                )?;
                let parsed: NativeTranslateResult = serde_json::from_str(&raw)
                    .map_err(|e| format!("解析 macOS 翻译返回失败：{e} ({raw})"))?;
                return Ok(parsed);
            }
        }

        Err("当前环境未启用 macOS 原生翻译引擎".to_string())
    }

    pub fn request_macos_download(
        &self,
        source_lang: &str,
        target_lang: &str,
    ) -> Result<MacosDownloadResult, String> {
        #[cfg(target_os = "macos")]
        {
            if self.is_macos_native_active() {
                let raw = macos_ffi::request_download_json(source_lang, target_lang)?;
                let parsed: MacosDownloadResult = serde_json::from_str(&raw)
                    .map_err(|e| format!("解析 macOS 下载返回失败：{e} ({raw})"))?;
                return Ok(parsed);
            }
        }
        let _ = (source_lang, target_lang);
        Err("当前系统不支持拉起 macOS 系统翻译下载窗".to_string())
    }

    pub fn resolve_local_route(&self, source_lang: &str, target_lang: &str) -> LocalRouteCheckResult {
        if !is_supported_lang(source_lang) || !is_supported_lang(target_lang) {
            return LocalRouteCheckResult {
                ok: false,
                route: None,
                missing_langs: Vec::new(),
                error: Some("暂不支持所选语种".to_string()),
            };
        }
        if source_lang == target_lang {
            return LocalRouteCheckResult {
                ok: false,
                route: None,
                missing_langs: Vec::new(),
                error: Some("源语言与目标语言相同".to_string()),
            };
        }

        let manifest = self.manifest.lock().unwrap().clone();
        let wasm_rel = self.verify_wasm_present(&manifest);

        let mut needed_packs: Vec<String> = Vec::new();
        if source_lang != "en" {
            needed_packs.push(source_lang.to_string());
        }
        if target_lang != "en" && target_lang != source_lang {
            needed_packs.push(target_lang.to_string());
        }

        let mut missing: Vec<String> = Vec::new();
        for lang in &needed_packs {
            let ready = manifest
                .packs
                .get(lang)
                .map(|p| self.verify_pack_files_present(p))
                .unwrap_or(false);
            if !ready || wasm_rel.is_none() {
                missing.push(lang.clone());
            }
        }

        if !missing.is_empty() {
            return LocalRouteCheckResult {
                ok: false,
                route: None,
                missing_langs: missing,
                error: None,
            };
        }

        let Some(wasm_rel_path) = wasm_rel else {
            return LocalRouteCheckResult {
                ok: false,
                route: None,
                missing_langs: needed_packs,
                error: None,
            };
        };

        let find_dir = |pack_lang: &str, s: &str, t: &str| -> Option<LocalModelDirectionFiles> {
            manifest.packs.get(pack_lang).and_then(|p| {
                p.directions
                    .iter()
                    .find(|d| d.source_lang == s && d.target_lang == t)
                    .cloned()
            })
        };

        let steps = if source_lang == "en" {
            match find_dir(target_lang, "en", target_lang) {
                Some(d) => vec![d],
                None => {
                    return LocalRouteCheckResult {
                        ok: false,
                        route: None,
                        missing_langs: vec![target_lang.to_string()],
                        error: None,
                    };
                }
            }
        } else if target_lang == "en" {
            match find_dir(source_lang, source_lang, "en") {
                Some(d) => vec![d],
                None => {
                    return LocalRouteCheckResult {
                        ok: false,
                        route: None,
                        missing_langs: vec![source_lang.to_string()],
                        error: None,
                    };
                }
            }
        } else {
            match (
                find_dir(source_lang, source_lang, "en"),
                find_dir(target_lang, "en", target_lang),
            ) {
                (Some(d1), Some(d2)) => vec![d1, d2],
                (d1, d2) => {
                    let mut m = Vec::new();
                    if d1.is_none() {
                        m.push(source_lang.to_string());
                    }
                    if d2.is_none() {
                        m.push(target_lang.to_string());
                    }
                    return LocalRouteCheckResult {
                        ok: false,
                        route: None,
                        missing_langs: m,
                        error: None,
                    };
                }
            }
        };

        LocalRouteCheckResult {
            ok: true,
            route: Some(LocalTranslationRoutePayload {
                wasm_rel_path,
                steps,
            }),
            missing_langs: Vec::new(),
            error: None,
        }
    }

    async fn fetch_remote_catalog(&self, client: &reqwest::Client) -> Result<RemoteCatalogCache, String> {
        {
            let guard = self.remote_cache.lock().unwrap();
            if let Some(cached) = guard.as_ref() {
                if cached.fetched_at.elapsed() < Duration::from_secs(1800) {
                    return Ok(cached.clone());
                }
            }
        }

        let wasm_env: MozillaRecordsEnvelope<MozillaWasmRecord> = client
            .get(MOZILLA_WASM_RECORDS_URL)
            .send()
            .await
            .map_err(|e| format!("拉取 Mozilla WASM 清单失败（请检查网络连接）：{e}"))?
            .error_for_status()
            .map_err(|e| format!("Mozilla WASM 清单响应异常：{e}"))?
            .json()
            .await
            .map_err(|e| format!("解析 Mozilla WASM 清单失败：{e}"))?;

        let wasm = wasm_env
            .data
            .into_iter()
            .filter(|r| r.name == "bergamot-translator" && r.version.starts_with("3."))
            .max_by(|a, b| compare_semver_str(&a.version, &b.version))
            .ok_or_else(|| "未找到匹配的 Bergamot v3.0 推理运行时".to_string())?;

        let models_env: MozillaRecordsEnvelope<MozillaModelRecord> = client
            .get(MOZILLA_MODELS_V2_URL)
            .send()
            .await
            .map_err(|e| format!("拉取 Mozilla 离线语言包清单失败（请检查网络连接）：{e}"))?
            .error_for_status()
            .map_err(|e| format!("Mozilla 离线语言包清单响应异常：{e}"))?
            .json()
            .await
            .map_err(|e| format!("解析 Mozilla 离线语言包清单失败：{e}"))?;

        let catalog = RemoteCatalogCache {
            fetched_at: Instant::now(),
            wasm,
            models: models_env.data,
        };
        *self.remote_cache.lock().unwrap() = Some(catalog.clone());
        Ok(catalog)
    }

    pub fn cancel_download(&self, lang: &str) {
        let guard = self.active_downloads.lock().unwrap();
        if let Some((flag, tx, _)) = guard.get(lang) {
            flag.store(true, Ordering::SeqCst);
            let _ = tx.send(true);
        }
    }

    /// 删除指定离线语言包：先通知正在进行的下载取消并等待语种异步互斥锁释放，再安全移除目录与清单记录
    pub async fn delete_lang_pack(&self, lang: &str) -> Result<(), String> {
        if lang == "en" {
            return Err("英语为内置中转枢纽，无需删除".to_string());
        }
        if !is_supported_lang(lang) {
            return Err(format!("不支持的语种：{lang}"));
        }
        self.cancel_download(lang);

        let lock = self.lang_lock(lang);
        let _guard = lock.lock().await;

        let dir = self.cache_dir.join(lang);
        let tmp_dir = self.cache_dir.join(format!("{lang}.tmp"));
        tokio::task::spawn_blocking(move || -> Result<(), String> {
            if dir.exists() {
                fs::remove_dir_all(&dir).map_err(|e| format!("删除语言包目录失败：{e}"))?;
            }
            if tmp_dir.exists() {
                let _ = fs::remove_dir_all(&tmp_dir);
            }
            Ok(())
        })
        .await
        .map_err(|e| format!("调度删除语言包任务失败：{e}"))??;

        // 先在副本上移除语种并写盘成功后再提交内存态，与安装路径保持事务风格一致
        let mut manifest = self.manifest.lock().unwrap();
        let mut next_manifest = manifest.clone();
        next_manifest.packs.remove(lang);
        self.save_manifest(&next_manifest)?;
        *manifest = next_manifest;
        Ok(())
    }

    /// 下载并安装指定语种的双向离线翻译语言包（语种级异步互斥串行，支持即时取消）
    pub async fn download_lang_pack(
        &self,
        app: &AppHandle,
        lang: String,
    ) -> Result<TranslationLangPackStatus, String> {
        if lang == "en" {
            return Ok(TranslationLangPackStatus {
                lang: "en".to_string(),
                installed: true,
                is_pivot_hub: Some(true),
                download_bytes: Some(0),
                disk_bytes: Some(0),
                downloading: Some(false),
                progress: Some(100),
            });
        }
        if !is_supported_lang(&lang) {
            return Err(format!("暂不支持下载语种：{lang}"));
        }

        let cancel_flag = Arc::new(AtomicBool::new(false));
        let (cancel_tx, mut cancel_rx) = tokio::sync::watch::channel(false);
        {
            let mut active = self.active_downloads.lock().unwrap();
            if active.contains_key(&lang) {
                return Err(format!("语言包 {lang} 正在下载中，请稍候"));
            }
            active.insert(lang.clone(), (cancel_flag.clone(), cancel_tx, 0));
        }

        let lock = self.lang_lock(&lang);
        let _pack_guard = lock.lock().await;

        let result = if cancel_flag.load(Ordering::SeqCst) || *cancel_rx.borrow() {
            Err("已取消语言包下载".to_string())
        } else {
            self.download_lang_pack_inner(app, &lang, &cancel_flag, &mut cancel_rx)
                .await
        };

        {
            let mut active = self.active_downloads.lock().unwrap();
            active.remove(&lang);
        }

        match result {
            Ok(status) => {
                self.emit_progress(app, &lang, "done", 1, 1, 100, None);
                Ok(status)
            }
            Err(err) => {
                let phase = if cancel_flag.load(Ordering::SeqCst) {
                    "cancelled"
                } else {
                    "error"
                };
                self.emit_progress(app, &lang, phase, 0, 0, 0, Some(err.clone()));
                Err(err)
            }
        }
    }

    fn emit_progress(
        &self,
        app: &AppHandle,
        lang: &str,
        phase: &str,
        downloaded_bytes: u64,
        total_bytes: u64,
        percent: u8,
        error: Option<String>,
    ) {
        if let Ok(mut active) = self.active_downloads.lock() {
            if let Some(entry) = active.get_mut(lang) {
                entry.2 = percent;
            }
        }
        let _ = app.emit(
            "translate://download-progress",
            TranslationDownloadProgress {
                lang: lang.to_string(),
                phase: phase.to_string(),
                downloaded_bytes,
                total_bytes,
                percent,
                error,
            },
        );
    }

    /// 执行单语种离线语言包的清单拉取、共享 WASM 运行时安装、流式下载校验、后台 Zstd 流式解压与原子落盘
    async fn download_lang_pack_inner(
        &self,
        app: &AppHandle,
        lang: &str,
        cancel_flag: &Arc<AtomicBool>,
        cancel_rx: &mut tokio::sync::watch::Receiver<bool>,
    ) -> Result<TranslationLangPackStatus, String> {
        self.emit_progress(app, lang, "fetching_manifest", 0, 0, 0, None);

        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(20))
            .timeout(Duration::from_secs(600))
            .user_agent("AnchorWorkbench/1.2")
            .build()
            .map_err(|e| format!("初始化下载客户端失败：{e}"))?;

        let catalog = tokio::select! {
            biased;
            _ = wait_until_cancelled(cancel_rx) => {
                return Err("已取消语言包下载".to_string());
            }
            res = self.fetch_remote_catalog(&client) => res?,
        };
        if cancel_flag.load(Ordering::SeqCst) {
            return Err("已取消语言包下载".to_string());
        }
        let en_to_lang = select_direction_records(&catalog.models, "en", lang);
        let lang_to_en = select_direction_records(&catalog.models, lang, "en");
        if en_to_lang.is_empty() || lang_to_en.is_empty() {
            return Err(format!("Mozilla 离线模型清单中缺少 {lang} 双向模型"));
        }

        let need_wasm = {
            let m = self.manifest.lock().unwrap();
            let wasm_ok = m
                .wasm_rel_path
                .as_ref()
                .map(|rel| self.cache_dir.join(rel).is_file())
                .unwrap_or(false)
                && m.wasm_hash.as_deref() == Some(catalog.wasm.attachment.hash.as_str());
            !wasm_ok
        };

        let mut total_bytes: u64 = 0;
        if need_wasm {
            total_bytes += catalog.wasm.attachment.size;
        }
        for r in en_to_lang.iter().chain(lang_to_en.iter()) {
            total_bytes += r.attachment.size;
        }
        let mut downloaded_bytes: u64 = 0;
        let mut last_emit = Instant::now() - Duration::from_secs(1);

        // 1. 串行确保 Bergamot WASM v3.0 运行时已流式落盘缓存（加独立互斥锁并按语种隔离临时文件，杜绝并发踩踏）
        if need_wasm {
            let _wasm_guard = tokio::select! {
                biased;
                _ = wait_until_cancelled(cancel_rx) => {
                    return Err("已取消语言包下载".to_string());
                }
                guard = self.wasm_lock.lock() => guard,
            };
            if cancel_flag.load(Ordering::SeqCst) {
                return Err("已取消语言包下载".to_string());
            }
            let still_need_wasm = {
                let m = self.manifest.lock().unwrap();
                let wasm_ok = m
                    .wasm_rel_path
                    .as_ref()
                    .map(|rel| self.cache_dir.join(rel).is_file())
                    .unwrap_or(false)
                    && m.wasm_hash.as_deref() == Some(catalog.wasm.attachment.hash.as_str());
                !wasm_ok
            };
            if still_need_wasm {
                let runtime_dir = self.cache_dir.join("runtime");
                fs::create_dir_all(&runtime_dir)
                    .map_err(|e| format!("创建翻译运行时目录失败：{e}"))?;
                let wasm_url =
                    format!("{MOZILLA_ATTACHMENT_BASE_URL}{}", catalog.wasm.attachment.location);
                let tmp_wasm = runtime_dir.join(format!("bergamot-translator.wasm.{lang}.tmp"));
                let final_wasm = runtime_dir.join("bergamot-translator.wasm");
                self.stream_download_verified_to_file(
                    &client,
                    &wasm_url,
                    &tmp_wasm,
                    &catalog.wasm.attachment.hash,
                    cancel_flag,
                    cancel_rx,
                    |delta| {
                        downloaded_bytes += delta;
                        if last_emit.elapsed() >= Duration::from_millis(120) {
                            let pct = ((downloaded_bytes * 92) / total_bytes.max(1)).min(92) as u8;
                            self.emit_progress(
                                app,
                                lang,
                                "downloading",
                                downloaded_bytes,
                                total_bytes,
                                pct,
                                None,
                            );
                            last_emit = Instant::now();
                        }
                    },
                )
                .await
                .inspect_err(|_| {
                    let _ = fs::remove_file(&tmp_wasm);
                })?;

                if final_wasm.exists() {
                    let _ = fs::remove_file(&final_wasm);
                }
                fs::rename(&tmp_wasm, &final_wasm)
                    .inspect_err(|_| {
                        let _ = fs::remove_file(&tmp_wasm);
                    })
                    .map_err(|e| format!("落盘 Bergamot WASM 运行时失败：{e}"))?;

                // 先在副本上更新清单并原子写盘成功后再提交内存态，避免写盘失败导致内存与磁盘分叉
                let mut m = self.manifest.lock().unwrap();
                let mut next_manifest = m.clone();
                next_manifest.version = 1;
                next_manifest.wasm_rel_path = Some("runtime/bergamot-translator.wasm".to_string());
                next_manifest.wasm_hash = Some(catalog.wasm.attachment.hash.clone());
                self.save_manifest(&next_manifest)?;
                *m = next_manifest;
            } else {
                downloaded_bytes += catalog.wasm.attachment.size;
            }
        }

        // 2. 下载并流式解压双向模型文件至临时目录 `<cache_dir>/<lang>.tmp/`（由守卫确保任意错误路径自动清理）
        let tmp_pack_dir = self.cache_dir.join(format!("{lang}.tmp"));
        if tmp_pack_dir.exists() {
            let _ = fs::remove_dir_all(&tmp_pack_dir);
        }
        fs::create_dir_all(&tmp_pack_dir)
            .map_err(|e| format!("创建临时语言包目录失败：{e}"))?;
        let mut tmp_pack_guard = TempDirCleanupGuard::new(tmp_pack_dir.clone());

        let mut directions: Vec<LocalModelDirectionFiles> = Vec::with_capacity(2);
        let mut total_disk_bytes: u64 = 0;

        for (src, tgt, recs) in [
            ("en", lang, en_to_lang),
            (lang, "en", lang_to_en),
        ] {
            let dir_folder = format!("{src}_{tgt}");
            let tmp_sub = tmp_pack_dir.join(&dir_folder);
            fs::create_dir_all(&tmp_sub)
                .map_err(|e| format!("创建模型方向目录失败：{e}"))?;

            let mut model_name = String::new();
            let mut model_rel = String::new();
            let mut lex_rel: Option<String> = None;
            let mut vocab_rel: Option<String> = None;
            let mut src_vocab_rel: Option<String> = None;
            let mut trg_vocab_rel: Option<String> = None;

            for rec in recs {
                if cancel_flag.load(Ordering::SeqCst) {
                    let _ = fs::remove_dir_all(&tmp_pack_dir);
                    return Err("已取消语言包下载".to_string());
                }
                let ext = match rec.file_type.as_str() {
                    "vocab" | "srcvocab" | "trgvocab" => "spm",
                    _ => "bin",
                };
                let file_name = format!("{}.{ext}", rec.file_type);
                let disk_path = tmp_sub.join(&file_name);
                let is_zstd = rec.attachment.mimetype == "application/zstd"
                    || rec.attachment.filename.ends_with(".zst");
                let download_path = if is_zstd {
                    tmp_sub.join(format!("{file_name}.zst.dl"))
                } else {
                    disk_path.clone()
                };

                let url = format!("{MOZILLA_ATTACHMENT_BASE_URL}{}", rec.attachment.location);
                let written_dl_bytes = self
                    .stream_download_verified_to_file(
                        &client,
                        &url,
                        &download_path,
                        &rec.attachment.hash,
                        cancel_flag,
                        cancel_rx,
                        |delta| {
                            downloaded_bytes += delta;
                            if last_emit.elapsed() >= Duration::from_millis(120) {
                                let pct = ((downloaded_bytes * 92) / total_bytes.max(1)).min(92) as u8;
                                self.emit_progress(
                                    app,
                                    lang,
                                    "downloading",
                                    downloaded_bytes,
                                    total_bytes,
                                    pct,
                                    None,
                                );
                                last_emit = Instant::now();
                            }
                        },
                    )
                    .await
                    .inspect_err(|_| {
                        let _ = fs::remove_dir_all(&tmp_pack_dir);
                    })?;

                let written_final_bytes = if is_zstd {
                    self.emit_progress(
                        app,
                        lang,
                        "decompressing",
                        downloaded_bytes,
                        total_bytes,
                        95,
                        None,
                    );
                    let src_dl = download_path.clone();
                    let dst_final = disk_path.clone();
                    let expected_dec_hash = rec.decompressed_hash.clone();
                    let rec_name = rec.name.clone();
                    let cancel_bg = cancel_flag.clone();
                    let dec_bytes = tokio::task::spawn_blocking(move || {
                        let res = decompress_zstd_file_verified(
                            &src_dl,
                            &dst_final,
                            expected_dec_hash.as_deref(),
                            &rec_name,
                            &cancel_bg,
                        );
                        let _ = fs::remove_file(&src_dl);
                        res
                    })
                    .await
                    .map_err(|e| {
                        let _ = fs::remove_dir_all(&tmp_pack_dir);
                        format!("调度模型解压任务失败：{e}")
                    })?
                    .inspect_err(|_| {
                        let _ = fs::remove_dir_all(&tmp_pack_dir);
                    })?;
                    dec_bytes
                } else {
                    written_dl_bytes
                };

                total_disk_bytes += written_final_bytes;

                let rel_path = format!("{lang}/{dir_folder}/{file_name}");
                match rec.file_type.as_str() {
                    "model" => {
                        model_name = rec.name.clone();
                        model_rel = rel_path;
                    }
                    "lex" => lex_rel = Some(rel_path),
                    "vocab" => vocab_rel = Some(rel_path),
                    "srcvocab" => src_vocab_rel = Some(rel_path),
                    "trgvocab" => trg_vocab_rel = Some(rel_path),
                    _ => {}
                }
            }

            if model_rel.is_empty() {
                let _ = fs::remove_dir_all(&tmp_pack_dir);
                return Err(format!("语言包 {src}->{tgt} 缺少核心模型权重文件"));
            }
            directions.push(LocalModelDirectionFiles {
                source_lang: src.to_string(),
                target_lang: tgt.to_string(),
                model_name,
                model_rel_path: model_rel,
                lex_rel_path: lex_rel,
                vocab_rel_path: vocab_rel,
                src_vocab_rel_path: src_vocab_rel,
                trg_vocab_rel_path: trg_vocab_rel,
            });
        }

        self.emit_progress(app, lang, "verifying", total_bytes, total_bytes, 98, None);

        let final_pack_dir = self.cache_dir.join(lang);
        if final_pack_dir.exists() {
            fs::remove_dir_all(&final_pack_dir)
                .map_err(|e| format!("清理旧语言包目录失败：{e}"))?;
        }
        fs::rename(&tmp_pack_dir, &final_pack_dir)
            .map_err(|e| format!("原子落盘语言包目录失败：{e}"))?;
        tmp_pack_guard.disarm();

        let installed = InstalledLangPack {
            lang: lang.to_string(),
            disk_bytes: total_disk_bytes,
            directions,
        };
        {
            // 先克隆写盘成功后再更新内存清单，防止磁盘异常时内存滞留未持久化语言包记录
            let mut m = self.manifest.lock().unwrap();
            let mut next_manifest = m.clone();
            next_manifest.version = 1;
            next_manifest.packs.insert(lang.to_string(), installed);
            self.save_manifest(&next_manifest)?;
            *m = next_manifest;
        }

        let (approx_dl, _) = approx_pack_bytes(lang);
        Ok(TranslationLangPackStatus {
            lang: lang.to_string(),
            installed: true,
            is_pivot_hub: Some(false),
            download_bytes: Some(approx_dl),
            disk_bytes: Some(total_disk_bytes),
            downloading: Some(false),
            progress: Some(100),
        })
    }

    /// 边流式接收网络块边计算 SHA-256 并通过有界通道异步写盘，基于 watch 通道实现无丢信号即时取消与断流句柄安全回收
    async fn stream_download_verified_to_file<F>(
        &self,
        client: &reqwest::Client,
        url: &str,
        target_path: &Path,
        expected_sha256: &str,
        cancel_flag: &Arc<AtomicBool>,
        cancel_rx: &mut tokio::sync::watch::Receiver<bool>,
        mut on_chunk: F,
    ) -> Result<u64, String>
    where
        F: FnMut(u64),
    {
        if cancel_flag.load(Ordering::SeqCst) || *cancel_rx.borrow() {
            return Err("已取消语言包下载".to_string());
        }
        let resp = tokio::select! {
            biased;
            _ = wait_until_cancelled(cancel_rx) => {
                return Err("已取消语言包下载".to_string());
            }
            sent = client.get(url).send() => {
                sent.map_err(|e| format!("下载离线语言包失败：{e}"))?
                    .error_for_status()
                    .map_err(|e| format!("语言包文件响应异常：{e}"))?
            }
        };

        let (tx, mut rx) = tokio::sync::mpsc::channel::<Vec<u8>>(8);
        let dst = target_path.to_path_buf();
        let writer_handle = tokio::task::spawn_blocking(move || -> Result<(u64, String), String> {
            let file = fs::File::create(&dst)
                .map_err(|e| format!("创建临时下载文件失败：{e}"))?;
            let mut writer = BufWriter::with_capacity(64 * 1024, file);
            let mut hasher = Sha256::new();
            let mut written: u64 = 0;

            while let Some(chunk) = rx.blocking_recv() {
                hasher.update(&chunk);
                writer
                    .write_all(&chunk)
                    .map_err(|e| format!("流式写入模型文件失败：{e}"))?;
                written += chunk.len() as u64;
            }
            writer
                .flush()
                .map_err(|e| format!("刷新模型文件缓冲失败：{e}"))?;
            Ok((written, format!("{:x}", hasher.finalize())))
        });

        let mut stream = resp.bytes_stream();
        loop {
            if cancel_flag.load(Ordering::SeqCst) || *cancel_rx.borrow() {
                drop(tx);
                let _ = writer_handle.await;
                let _ = fs::remove_file(target_path);
                return Err("已取消语言包下载".to_string());
            }
            let next_item = tokio::select! {
                biased;
                _ = wait_until_cancelled(cancel_rx) => {
                    drop(tx);
                    let _ = writer_handle.await;
                    let _ = fs::remove_file(target_path);
                    return Err("已取消语言包下载".to_string());
                }
                item = stream.next() => item,
            };
            let Some(chunk_res) = next_item else {
                break;
            };
            let chunk = match chunk_res {
                Ok(c) => c,
                Err(e) => {
                    // 网络断流时先关闭发送通道并等待写盘线程完全退出释放文件句柄，再删除临时文件（防 Windows 句柄占用残留）
                    drop(tx);
                    let _ = writer_handle.await;
                    let _ = fs::remove_file(target_path);
                    return Err(format!("下载数据流中断：{e}"));
                }
            };
            let len = chunk.len() as u64;
            if tx.send(chunk.to_vec()).await.is_err() {
                break;
            }
            on_chunk(len);
        }
        drop(tx);

        let (written, actual) = writer_handle
            .await
            .map_err(|e| format!("等待流式写盘任务失败：{e}"))??;

        if !expected_sha256.is_empty() && actual != expected_sha256 {
            let _ = fs::remove_file(target_path);
            return Err("下载文件 SHA-256 校验不匹配，请重试".to_string());
        }
        Ok(written)
    }

    /// Reads an offline translation asset (`.wasm`, `.bin`, `.spm`) strictly inside `cache_dir`.
    pub fn read_asset_bytes(&self, rel_path: &str) -> Result<Vec<u8>, String> {
        validate_translate_asset_rel_path(rel_path)?;
        let full = self.cache_dir.join(rel_path);
        let canonical_base = fs::canonicalize(&self.cache_dir)
            .map_err(|e| format!("定位本地翻译缓存目录失败：{e}"))?;
        let canonical_file =
            fs::canonicalize(&full).map_err(|e| format!("找不到本地翻译资产 {rel_path}：{e}"))?;
        if !canonical_file.starts_with(&canonical_base) {
            return Err("非法的翻译资产路径".to_string());
        }
        fs::read(&canonical_file).map_err(|e| format!("读取本地翻译资产失败：{e}"))
    }
}

pub fn validate_translate_asset_rel_path(rel_path: &str) -> Result<(), String> {
    let trimmed = rel_path.trim();
    if trimmed.is_empty() || trimmed.len() > 180 || trimmed.contains('\0') || trimmed.contains('\\')
    {
        return Err("非法翻译资产路径".to_string());
    }
    if trimmed.starts_with('/') {
        return Err("不允许绝对路径".to_string());
    }
    let path = Path::new(trimmed);
    let mut parts: Vec<&str> = Vec::new();
    for comp in path.components() {
        match comp {
            Component::Normal(os) => {
                let s = os.to_str().ok_or_else(|| "非法 UTF-8 路径".to_string())?;
                parts.push(s);
            }
            _ => return Err("翻译资产路径禁止上级目录跳转".to_string()),
        }
    }
    if parts.len() < 2 || parts.len() > 3 {
        return Err("翻译资产路径层级无效".to_string());
    }
    let root = parts[0];
    if root != "runtime" && !is_supported_lang(root) {
        return Err(format!("未知的语言包目录：{root}"));
    }
    let file_name = *parts.last().unwrap();
    if !(file_name.ends_with(".wasm")
        || file_name.ends_with(".bin")
        || file_name.ends_with(".spm"))
    {
        return Err("不允许读取该扩展名的文件".to_string());
    }
    Ok(())
}

/// 流式从磁盘 `.zst` 解压到目标文件并边解压边校验 SHA-256（固定 64 KB 内存缓冲，支持取消）
fn decompress_zstd_file_verified(
    src_path: &Path,
    dst_path: &Path,
    expected_sha256: Option<&str>,
    rec_name: &str,
    cancel_flag: &AtomicBool,
) -> Result<u64, String> {
    let src_file = fs::File::open(src_path).map_err(|e| format!("打开压缩模型文件失败：{e}"))?;
    let reader = BufReader::with_capacity(64 * 1024, src_file);
    let mut decoder =
        ruzstd::StreamingDecoder::new(reader).map_err(|e| format!("初始化 Zstd 解压器失败：{e}"))?;

    let dst_file =
        fs::File::create(dst_path).map_err(|e| format!("创建解压输出模型文件失败：{e}"))?;
    let mut writer = BufWriter::with_capacity(64 * 1024, dst_file);
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    let mut total_written: u64 = 0;

    loop {
        if cancel_flag.load(Ordering::SeqCst) {
            return Err("已取消语言包下载".to_string());
        }
        let n = decoder
            .read(&mut buf)
            .map_err(|e| format!("解压 Zstd 模型文件失败：{e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        writer
            .write_all(&buf[..n])
            .map_err(|e| format!("写入解压后模型文件失败：{e}"))?;
        total_written += n as u64;
    }

    writer
        .flush()
        .map_err(|e| format!("刷新解压输出文件失败：{e}"))?;

    if let Some(expected) = expected_sha256 {
        let actual = format!("{:x}", hasher.finalize());
        if actual != expected {
            let _ = fs::remove_file(dst_path);
            return Err(format!("模型文件 {rec_name} 解压校验失败"));
        }
    }
    Ok(total_written)
}

pub fn open_os_language_settings(kind: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let _ = kind;
        let status = std::process::Command::new("open")
            .arg("x-apple.systempreferences:com.apple.Localization-Settings.extension")
            .status();
        if status.map(|s| s.success()).unwrap_or(false) {
            return Ok(());
        }
        std::process::Command::new("open")
            .arg("x-apple.systempreferences:com.apple.preference.international")
            .spawn()
            .map_err(|e| format!("打开 macOS 语言与地区设置失败：{e}"))?;
        Ok(())
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let _ = kind;
        std::process::Command::new("cmd")
            .args(["/C", "start", "", "ms-settings:regionlanguage"])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("打开 Windows 语言和区域设置失败：{e}"))?;
        Ok(())
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = kind;
        Err("当前平台不支持自动打开系统语言设置".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn test_validate_translate_asset_rel_path() {
        assert!(validate_translate_asset_rel_path("runtime/bergamot-translator.wasm").is_ok());
        assert!(validate_translate_asset_rel_path("zh-Hans/en_zh-Hans/model.bin").is_ok());
        assert!(validate_translate_asset_rel_path("ja/ja_en/vocab.spm").is_ok());

        assert!(validate_translate_asset_rel_path("../config.json").is_err());
        assert!(validate_translate_asset_rel_path("/etc/passwd").is_err());
        assert!(validate_translate_asset_rel_path("zh-Hans/en_zh-Hans/../../secret.bin").is_err());
        assert!(validate_translate_asset_rel_path("unknown/en_x/model.bin").is_err());
        assert!(validate_translate_asset_rel_path("zh-Hans/en_zh-Hans/script.sh").is_err());
    }

    #[test]
    fn test_select_direction_records_prefers_base_memory_and_latest_version() {
        let mk = |ft: &str, arch: &str, ver: &str| MozillaModelRecord {
            name: format!("{ft}.{ver}.bin"),
            version: ver.to_string(),
            file_type: ft.to_string(),
            architecture: arch.to_string(),
            source_language: "ja".to_string(),
            target_language: "en".to_string(),
            decompressed_hash: None,
            attachment: MozillaAttachment {
                hash: "abc".to_string(),
                size: 10,
                filename: "f.zst".to_string(),
                location: "loc".to_string(),
                mimetype: "application/zstd".to_string(),
            },
        };
        let recs = vec![
            mk("model", "base", "3.2"),
            mk("model", "base-memory", "3.0"),
            mk("model", "base-memory", "3.1"),
            mk("vocab", "base-memory", "3.0"),
        ];
        let picked = select_direction_records(&recs, "ja", "en");
        assert_eq!(picked.len(), 2);
        let model = picked.iter().find(|r| r.file_type == "model").unwrap();
        assert_eq!(model.architecture, "base-memory");
        assert_eq!(model.version, "3.1");
    }

    #[test]
    fn test_local_route_pivot_and_missing_pack_detection() {
        let tmp = tempdir().unwrap();
        let rt = TranslateRuntime::new(tmp.path().to_path_buf());

        // Nothing installed -> ja -> zh-Hans needs both ja & zh-Hans
        let r0 = rt.resolve_local_route("ja", "zh-Hans");
        assert!(!r0.ok);
        assert_eq!(r0.missing_langs, vec!["ja".to_string(), "zh-Hans".to_string()]);

        // Populate runtime wasm + zh-Hans pack only
        fs::create_dir_all(tmp.path().join("runtime")).unwrap();
        fs::write(tmp.path().join("runtime/bergamot-translator.wasm"), b"wasm").unwrap();
        fs::create_dir_all(tmp.path().join("zh-Hans/en_zh-Hans")).unwrap();
        fs::create_dir_all(tmp.path().join("zh-Hans/zh-Hans_en")).unwrap();
        fs::write(tmp.path().join("zh-Hans/en_zh-Hans/model.bin"), b"m1").unwrap();
        fs::write(tmp.path().join("zh-Hans/en_zh-Hans/vocab.spm"), b"v1").unwrap();
        fs::write(tmp.path().join("zh-Hans/zh-Hans_en/model.bin"), b"m2").unwrap();
        fs::write(tmp.path().join("zh-Hans/zh-Hans_en/vocab.spm"), b"v2").unwrap();

        {
            let mut m = rt.manifest.lock().unwrap();
            m.version = 1;
            m.wasm_rel_path = Some("runtime/bergamot-translator.wasm".to_string());
            m.packs.insert(
                "zh-Hans".to_string(),
                InstalledLangPack {
                    lang: "zh-Hans".to_string(),
                    disk_bytes: 100,
                    directions: vec![
                        LocalModelDirectionFiles {
                            source_lang: "en".to_string(),
                            target_lang: "zh-Hans".to_string(),
                            model_name: "model.enzh.intgemm.alphas.bin".to_string(),
                            model_rel_path: "zh-Hans/en_zh-Hans/model.bin".to_string(),
                            lex_rel_path: None,
                            vocab_rel_path: Some("zh-Hans/en_zh-Hans/vocab.spm".to_string()),
                            src_vocab_rel_path: None,
                            trg_vocab_rel_path: None,
                        },
                        LocalModelDirectionFiles {
                            source_lang: "zh-Hans".to_string(),
                            target_lang: "en".to_string(),
                            model_name: "model.zhen.intgemm.alphas.bin".to_string(),
                            model_rel_path: "zh-Hans/zh-Hans_en/model.bin".to_string(),
                            lex_rel_path: None,
                            vocab_rel_path: Some("zh-Hans/zh-Hans_en/vocab.spm".to_string()),
                            src_vocab_rel_path: None,
                            trg_vocab_rel_path: None,
                        },
                    ],
                },
            );
        }

        // en <-> zh-Hans succeeds immediately (1 step)
        let r_en_zh = rt.resolve_local_route("en", "zh-Hans");
        assert!(r_en_zh.ok);
        assert_eq!(r_en_zh.route.unwrap().steps.len(), 1);

        // ja -> zh-Hans reports ONLY missing "ja"!
        let r_ja_zh = rt.resolve_local_route("ja", "zh-Hans");
        assert!(!r_ja_zh.ok);
        assert_eq!(r_ja_zh.missing_langs, vec!["ja".to_string()]);

        // Now install ja pack -> ja <-> zh-Hans succeeds with 2 pivot steps!
        fs::create_dir_all(tmp.path().join("ja/en_ja")).unwrap();
        fs::create_dir_all(tmp.path().join("ja/ja_en")).unwrap();
        fs::write(tmp.path().join("ja/en_ja/model.bin"), b"m3").unwrap();
        fs::write(tmp.path().join("ja/en_ja/vocab.spm"), b"v3").unwrap();
        fs::write(tmp.path().join("ja/ja_en/model.bin"), b"m4").unwrap();
        fs::write(tmp.path().join("ja/ja_en/vocab.spm"), b"v4").unwrap();
        {
            let mut m = rt.manifest.lock().unwrap();
            m.packs.insert(
                "ja".to_string(),
                InstalledLangPack {
                    lang: "ja".to_string(),
                    disk_bytes: 100,
                    directions: vec![
                        LocalModelDirectionFiles {
                            source_lang: "en".to_string(),
                            target_lang: "ja".to_string(),
                            model_name: "model.enja.intgemm.alphas.bin".to_string(),
                            model_rel_path: "ja/en_ja/model.bin".to_string(),
                            lex_rel_path: None,
                            vocab_rel_path: Some("ja/en_ja/vocab.spm".to_string()),
                            src_vocab_rel_path: None,
                            trg_vocab_rel_path: None,
                        },
                        LocalModelDirectionFiles {
                            source_lang: "ja".to_string(),
                            target_lang: "en".to_string(),
                            model_name: "model.jaen.intgemm.alphas.bin".to_string(),
                            model_rel_path: "ja/ja_en/model.bin".to_string(),
                            lex_rel_path: None,
                            vocab_rel_path: Some("ja/ja_en/vocab.spm".to_string()),
                            src_vocab_rel_path: None,
                            trg_vocab_rel_path: None,
                        },
                    ],
                },
            );
        }

        let r_ja_zh_ok = rt.resolve_local_route("ja", "zh-Hans");
        assert!(r_ja_zh_ok.ok);
        let steps = r_ja_zh_ok.route.unwrap().steps;
        assert_eq!(steps.len(), 2);
        assert_eq!((steps[0].source_lang.as_str(), steps[0].target_lang.as_str()), ("ja", "en"));
        assert_eq!((steps[1].source_lang.as_str(), steps[1].target_lang.as_str()), ("en", "zh-Hans"));

        let r_zh_ja_ok = rt.resolve_local_route("zh-Hans", "ja");
        assert!(r_zh_ja_ok.ok);
        let rev_steps = r_zh_ja_ok.route.unwrap().steps;
        assert_eq!((rev_steps[0].source_lang.as_str(), rev_steps[0].target_lang.as_str()), ("zh-Hans", "en"));
        assert_eq!((rev_steps[1].source_lang.as_str(), rev_steps[1].target_lang.as_str()), ("en", "ja"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn test_macos_native_translation_bridge_smoke() {
        let tmp = tempdir().unwrap();
        let rt = TranslateRuntime::new(tmp.path().to_path_buf());
        let info = rt.engine_info();
        assert!(
            info.engine == "macos_native" || info.engine == "local_bergamot",
            "unexpected engine: {}",
            info.engine
        );
        // Note: Apple's `LanguageAvailability` XPC requires an active Main RunLoop (present in
        // the Tauri GUI app, not inside `cargo test`'s worker thread), so we verify FFI linkage
        // and engine capability selection here without blocking headless CI runners.
        assert_eq!(SUPPORTED_LANGS.len(), 9);
    }
}
