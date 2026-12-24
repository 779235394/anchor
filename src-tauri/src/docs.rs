use crate::doc_roots::{
    build_doc_root_info, doc_stem_for_assets, is_external_markdown_name,
    normalize_path_for_compare, paths_overlap, DocRootConfig, ResolvedDocRoot,
};
use crate::storage::{atomic_write_bytes, atomic_write_text, SelfWriteTracker};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

static RENAME_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

/// 知识库全文搜索单文档正文缓存体积上限（2 MB，超限文档仅索引文件名与路径）
const MAX_INDEXED_DOC_BYTES: u64 = 2 * 1024 * 1024;
/// 最多同时缓存 32 个知识库根目录的搜索索引（覆盖工作区 + 最多 20 个外部挂载根防抖动）
const MAX_INDEXED_WORKSPACES: usize = 32;
/// 外部挂载目录树单次扫描条目上限，防止误选超大目录导致卡顿
pub const MAX_EXTERNAL_TREE_ENTRIES: usize = 20_000;
/// 外部挂载目录单次递归访问目录数上限，防止误挂载巨型纯代码树拖垮磁盘 I/O
const MAX_EXTERNAL_SCAN_DIRS: usize = 12_000;

#[derive(Debug, Clone)]
struct CachedDocIndexEntry {
    modified_ms: u64,
    byte_len: u64,
    name_lower: String,
    stem_lower: String,
    path_lower: String,
    content: String,
    content_lower: String,
}

static DOCS_SEARCH_INDEX: OnceLock<Mutex<HashMap<PathBuf, HashMap<String, CachedDocIndexEntry>>>> =
    OnceLock::new();

/// 知识星球单篇文档的增量出链缓存条目（按修改时间戳与字节大小判定失效）
#[derive(Debug, Clone)]
struct CachedDocLinks {
    modified_ms: u64,
    byte_len: u64,
    raw_targets: Vec<String>,
}

static DOCS_GRAPH_INDEX: OnceLock<Mutex<HashMap<PathBuf, HashMap<String, CachedDocLinks>>>> =
    OnceLock::new();

/// 获取全局知识库增量搜索内存索引的互斥锁引用
fn docs_search_index() -> &'static Mutex<HashMap<PathBuf, HashMap<String, CachedDocIndexEntry>>> {
    DOCS_SEARCH_INDEX.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 获取全局知识星球增量引用图谱内存索引的互斥锁引用
fn docs_graph_index() -> &'static Mutex<HashMap<PathBuf, HashMap<String, CachedDocLinks>>> {
    DOCS_GRAPH_INDEX.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 知识星球星系元信息（对应自有工作区或单个当前在线外部挂载根）
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeGraphGalaxy {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub root_id: Option<String>,
    pub doc_count: usize,
}

/// 知识星球节点（严格以真实文档为唯一维度）
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeGraphNode {
    pub path: String,
    pub root_id: Option<String>,
    pub galaxy_id: String,
    pub rel_path: String,
    pub folder: String,
    pub title: String,
    pub is_pdf: bool,
    pub updated_at: u64,
    pub size: u64,
    pub in_degree: usize,
    pub out_degree: usize,
}

/// 知识星球有向引用边（按源文档与目标文档去重聚合，weight 记录出现次数）
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeGraphEdge {
    pub source: String,
    pub target: String,
    pub weight: usize,
}

/// 知识星球后端图谱快照载荷
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeGraphPayload {
    pub galaxies: Vec<KnowledgeGraphGalaxy>,
    pub nodes: Vec<KnowledgeGraphNode>,
    pub edges: Vec<KnowledgeGraphEdge>,
}

pub const DOCS_DIR_NAME: &str = "docs";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DocEntry {
    pub rel_path: String,
    pub name: String,
    pub is_dir: bool,
    pub updated_at: u64,
    pub size: u64,
    /// 外部文档同级目录是否存在同名 `<文档名>.assets/` 资源文件夹（工作区省略）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_assets: Option<bool>,
}

/// 重命名 / 移动文档结果（包含是否连带移动图片文件夹与正文改写路径集合）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameDocResult {
    pub new_rel_path: String,
    pub rewritten_paths: Vec<String>,
    pub assets_moved: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocFileContent {
    pub rel_path: String,
    pub content: String,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocSearchHit {
    pub rel_path: String,
    pub name: String,
    pub snippet: String,
    pub updated_at: u64,
    #[serde(default)]
    pub score: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderImportResult {
    pub root_folder_rel_path: String,
    pub imported_docs: Vec<DocEntry>,
    pub skipped_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PathsImportResult {
    pub imported_docs: Vec<DocEntry>,
    pub imported_folders: Vec<String>,
    pub skipped_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocHistoryEntry {
    pub id: String,
    pub saved_at: u64,
    pub byte_len: u64,
    pub preview: String,
}

pub fn docs_root(data_dir: &Path) -> PathBuf {
    data_dir.join(DOCS_DIR_NAME)
}

fn system_time_ms(t: SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn file_updated_ms(path: &Path) -> u64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .map(system_time_ms)
        .unwrap_or(0)
}

fn is_forbidden_segment(seg: &str) -> bool {
    if seg.is_empty() || seg == "." || seg == ".." || seg.starts_with('.') {
        return true;
    }
    if seg.ends_with(' ') || seg.ends_with('.') {
        return true;
    }
    seg.chars().any(|c| {
        matches!(
            c,
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0'
        ) || c.is_control()
    })
}

/// Validates and resolves a forward-slash relative path strictly inside `<dataDir>/docs/`.
pub fn resolve_doc_path(data_dir: &Path, rel_path: &str) -> Result<(String, PathBuf), String> {
    let raw = rel_path.trim();
    if raw.starts_with('/') || raw.starts_with('\\') {
        return Err("文档路径必须是相对路径".to_string());
    }
    let trimmed = raw.replace('\\', "/");
    let stripped = trimmed.trim_end_matches('/');
    if stripped.is_empty() {
        return Err("文档路径不能为空".to_string());
    }

    let mut clean_segments: Vec<&str> = Vec::new();
    for seg in stripped.split('/') {
        if is_forbidden_segment(seg) {
            return Err(format!("包含非法路径或文件名字符：{seg}"));
        }
        clean_segments.push(seg);
    }

    let normalized = clean_segments.join("/");
    let mut full = docs_root(data_dir);
    for seg in &clean_segments {
        full.push(seg);
    }
    Ok((normalized, full))
}

/// Validates and resolves an optional relative folder path (empty string = `<dataDir>/docs/`).
pub fn resolve_doc_dir_path(data_dir: &Path, rel_dir: &str) -> Result<(String, PathBuf), String> {
    let trimmed = rel_dir.trim().replace('\\', "/");
    let stripped = trimmed.trim_matches('/');
    if stripped.is_empty() {
        return Ok((String::new(), docs_root(data_dir)));
    }
    resolve_doc_path(data_dir, stripped)
}

fn is_md_path(rel_path: &str) -> bool {
    rel_path.to_lowercase().ends_with(".md")
}

fn is_pdf_path(rel_path: &str) -> bool {
    rel_path.to_lowercase().ends_with(".pdf")
}

fn ensure_md_extension(rel_path: &str) -> Result<(), String> {
    if !is_md_path(rel_path) {
        return Err("知识库文档仅支持 .md 格式文件".to_string());
    }
    Ok(())
}

fn ensure_pdf_extension(rel_path: &str) -> Result<(), String> {
    if !is_pdf_path(rel_path) {
        return Err("仅支持读取 .pdf 格式文件".to_string());
    }
    Ok(())
}

fn walk_docs_dir(root: &Path, current: &Path, out: &mut Vec<DocEntry>) -> Result<(), String> {
    let read_dir = match fs::read_dir(current) {
        Ok(rd) => rd,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(format!("读取知识库目录失败 {}: {e}", current.display())),
    };

    for entry_res in read_dir {
        let entry = match entry_res {
            Ok(e) => e,
            Err(_) => continue,
        };
        let file_name_os = entry.file_name();
        let Some(name) = file_name_os.to_str() else {
            continue;
        };
        if name.starts_with('.') || name.ends_with(".tmp") || name.ends_with(".bak") {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let is_dir = meta.is_dir();
        if !is_dir && !is_md_path(name) && !is_pdf_path(name) {
            continue;
        }

        let rel = path
            .strip_prefix(root)
            .map_err(|e| format!("路径解析失败: {e}"))?;
        let rel_path = rel
            .components()
            .map(|c| c.as_os_str().to_string_lossy().to_string())
            .collect::<Vec<_>>()
            .join("/");
        let updated_at = meta.modified().map(system_time_ms).unwrap_or(0);
        let size = if is_dir { 0 } else { meta.len() };

        out.push(DocEntry {
            rel_path,
            name: name.to_string(),
            is_dir,
            updated_at,
            size,
            has_assets: None,
        });

        if is_dir {
            walk_docs_dir(root, &path, out)?;
        }
    }

    Ok(())
}

pub fn list_docs_tree(data_dir: &Path) -> Result<Vec<DocEntry>, String> {
    let root = docs_root(data_dir);
    fs::create_dir_all(&root).map_err(|e| format!("初始化知识库目录失败: {e}"))?;
    let mut entries = Vec::new();
    walk_docs_dir(&root, &root, &mut entries)?;
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.rel_path.to_lowercase().cmp(&b.rel_path.to_lowercase()))
    });
    Ok(entries)
}

pub fn read_doc_file(data_dir: &Path, rel_path: &str) -> Result<DocFileContent, String> {
    let (norm, full) = resolve_doc_path(data_dir, rel_path)?;
    ensure_md_extension(&norm)?;
    let content = fs::read_to_string(&full)
        .map_err(|e| format!("读取文档 {norm} 失败: {e}"))?;
    let updated_at = file_updated_ms(&full);
    Ok(DocFileContent {
        rel_path: norm,
        content,
        updated_at,
    })
}

/// 安全读取知识库目录内的二进制 PDF 文件字节流，供前端按需预览渲染
pub fn read_doc_pdf_bytes(data_dir: &Path, rel_path: &str) -> Result<Vec<u8>, String> {
    let (norm, full) = resolve_doc_path(data_dir, rel_path)?;
    ensure_pdf_extension(&norm)?;
    fs::read(&full).map_err(|e| format!("读取 PDF 文件 {norm} 失败: {e}"))
}

pub fn write_doc_file(
    data_dir: &Path,
    rel_path: &str,
    content: &str,
    tracker: &SelfWriteTracker,
) -> Result<DocFileContent, String> {
    let (norm, full) = resolve_doc_path(data_dir, rel_path)?;
    ensure_md_extension(&norm)?;
    tracker.record(&full);
    atomic_write_text(&full, content)?;
    let updated_at = file_updated_ms(&full);
    Ok(DocFileContent {
        rel_path: norm,
        content: content.replace("\r\n", "\n"),
        updated_at,
    })
}

pub fn create_doc_folder(
    data_dir: &Path,
    rel_path: &str,
    tracker: &SelfWriteTracker,
) -> Result<DocEntry, String> {
    let (norm, full) = resolve_doc_path(data_dir, rel_path)?;
    if full.exists() && !full.is_dir() {
        return Err(format!("同名文件已存在：{norm}"));
    }
    tracker.record(&full);
    fs::create_dir_all(&full).map_err(|e| format!("创建文件夹失败 {norm}: {e}"))?;
    let name = full
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(&norm)
        .to_string();
    Ok(DocEntry {
        rel_path: norm,
        name,
        is_dir: true,
        updated_at: file_updated_ms(&full),
        size: 0,
        has_assets: None,
    })
}

/// 重算单篇 Markdown 文档中指向工作区 `attachments/` 的相对路径层级深度
fn rewrite_attachment_relative_depth(content: &str, new_rel_path: &str) -> Option<String> {
    let depth = new_rel_path.matches('/').count();
    let expected_prefix = "../".repeat(depth + 1);
    let mut out = String::with_capacity(content.len() + 16);
    let mut rest = content;
    let mut changed = false;

    while let Some(idx) = rest.find("attachments/") {
        // 向前回溯紧邻的连续 `../`（兼容可选 `./`）
        let before = &rest[..idx];
        let mut prefix_start = before.len();
        loop {
            if prefix_start >= 3 && &before[prefix_start - 3..prefix_start] == "../" {
                prefix_start -= 3;
            } else {
                break;
            }
        }
        // 若不是相对父级路径（例如前一个字符是字母数字或 `:` 属于外链 URL），保持原样
        let valid_boundary = prefix_start < before.len()
            && (prefix_start == 0
                || matches!(
                    before.as_bytes()[prefix_start - 1],
                    b'(' | b'"' | b'\'' | b'<' | b'=' | b' ' | b'\t' | b'\n' | b'\r'
                ));
        if valid_boundary {
            let old_prefix = &before[prefix_start..];
            out.push_str(&before[..prefix_start]);
            out.push_str(&expected_prefix);
            out.push_str("attachments/");
            if old_prefix != expected_prefix {
                changed = true;
            }
        } else {
            out.push_str(&rest[..idx + "attachments/".len()]);
        }
        rest = &rest[idx + "attachments/".len()..];
    }

    if !changed {
        return None;
    }
    out.push_str(rest);
    Some(out)
}

/// 递归修复移动后的文档或文件夹内所有 Markdown 文件的相对附件路径深度
fn fix_moved_docs_attachment_paths(
    root_docs: &Path,
    target_path: &Path,
    tracker: &SelfWriteTracker,
) {
    if target_path.is_file() {
        let is_md = target_path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("md"));
        if !is_md {
            return;
        }
        let Ok(rel) = target_path.strip_prefix(root_docs) else {
            return;
        };
        let rel_posix = rel.to_string_lossy().replace('\\', "/");
        if let Ok(content) = fs::read_to_string(target_path) {
            if let Some(rewritten) = rewrite_attachment_relative_depth(&content, &rel_posix) {
                tracker.record(target_path);
                let _ = atomic_write_text(target_path, &rewritten);
                tracker.record(target_path);
            }
        }
        return;
    }
    if target_path.is_dir() {
        if let Ok(entries) = fs::read_dir(target_path) {
            for entry in entries.flatten() {
                fix_moved_docs_attachment_paths(root_docs, &entry.path(), tracker);
            }
        }
    }
}

/// 对链接路径中的 UTF-8 百分号编码（如 `%20`、`%28`、`%29`）执行安全解码
pub(crate) fn percent_decode_utf8(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex_str) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex_str, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| raw.to_string())
}

/// 对重算后的路径段中空格与括号进行最小安全编码，保持中文可读且兼容 Markdown 链接解析
fn encode_md_link_segment(seg: &str) -> String {
    let mut out = String::with_capacity(seg.len());
    for ch in seg.chars() {
        match ch {
            '%' => out.push_str("%25"),
            ' ' => out.push_str("%20"),
            '(' => out.push_str("%28"),
            ')' => out.push_str("%29"),
            '#' => out.push_str("%23"),
            _ => out.push(ch),
        }
    }
    out
}

/// 拆分 Markdown 链接括号内的目标路径与可选标题（例如 `./a.md "说明"`）
fn split_md_link_target_and_title(raw_inside: &str) -> (&str, Option<&str>) {
    let trimmed = raw_inside.trim();
    if trimmed.starts_with('<') {
        if let Some(gt_idx) = trimmed.find('>') {
            let target = &trimmed[1..gt_idx];
            let tail = trimmed[gt_idx + 1..].trim();
            if tail.is_empty() {
                return (target, None);
            }
            return (target, Some(tail));
        }
    }
    // 查找带空白分隔的引号标题部分（` "..."` 或 ` '...'`）
    let bytes = trimmed.as_bytes();
    for idx in 0..bytes.len() {
        if (bytes[idx] == b' ' || bytes[idx] == b'\t') && idx + 1 < bytes.len() {
            let rest = trimmed[idx..].trim_start();
            if (rest.starts_with('"') && rest.ends_with('"') && rest.len() >= 2)
                || (rest.starts_with('\'') && rest.ends_with('\'') && rest.len() >= 2)
            {
                return (trimmed[..idx].trim_end(), Some(rest));
            }
        }
    }
    (trimmed, None)
}

/// 将单篇文档所在目录与相对链接合并解析为根内规范相对路径（支持 `%20` 等 URL 编码与可选 `.markdown` 扩展名）
fn resolve_relative_doc_target(
    from_doc_rel: &str,
    raw_path: &str,
    allow_markdown_ext: bool,
) -> Option<String> {
    let decoded = percent_decode_utf8(raw_path.trim()).replace('\\', "/");
    let trimmed = decoded.trim();
    if trimmed.is_empty()
        || trimmed.starts_with('#')
        || trimmed.starts_with("//")
        || trimmed.contains(':')
    {
        return None;
    }
    let lower = trimmed.to_lowercase();
    let is_valid_ext = lower.ends_with(".md")
        || lower.ends_with(".pdf")
        || (allow_markdown_ext && lower.ends_with(".markdown"));
    if !is_valid_ext {
        return None;
    }
    let parent_dir = match from_doc_rel.rsplit_once('/') {
        Some((p, _)) => p,
        None => "",
    };
    let mut stack: Vec<&str> = if parent_dir.is_empty() {
        Vec::new()
    } else {
        parent_dir.split('/').filter(|s| !s.is_empty()).collect()
    };
    for seg in trimmed.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            stack.pop()?;
        } else {
            stack.push(seg);
        }
    }
    if stack.is_empty() {
        return None;
    }
    Some(stack.join("/"))
}

/// 从闭合右方括号反向按方括号深度匹配对应的开方括号，判断是否为 `![...](...)` 图片语法（支持嵌套方括号）
fn is_markdown_image_link_prefix(bytes: &[u8], close_bracket_idx: usize) -> bool {
    let mut depth = 1usize;
    let mut idx = close_bracket_idx;
    while idx > 0 {
        idx -= 1;
        if bytes[idx] == b']' {
            depth += 1;
        } else if bytes[idx] == b'[' {
            depth -= 1;
            if depth == 0 {
                return idx > 0 && bytes[idx - 1] == b'!';
            }
        }
    }
    false
}

/// 将单篇文档所在目录与相对链接合并解析为 `<dataDir>/docs/` 内的规范相对路径（支持 `%20` 等 URL 编码）
fn resolve_relative_md_target(from_doc_rel: &str, raw_path: &str) -> Option<String> {
    resolve_relative_doc_target(from_doc_rel, raw_path, false)
}

/// 提取单篇 Markdown 正文内的全部同根相对文档目标路径（严格跳过围栏代码块、行内反引号与图片语法）
fn extract_doc_outbound_targets(
    from_doc_rel: &str,
    content: &str,
    allow_markdown_ext: bool,
) -> Vec<String> {
    let mut targets: Vec<String> = Vec::new();
    let mut in_fence: Option<(char, usize)> = None;

    for line in content.split('\n') {
        let trimmed = line.trim_start();
        if let Some((f_char, f_len)) = in_fence {
            let marker_len = trimmed.chars().take_while(|c| *c == f_char).count();
            if marker_len >= f_len && trimmed[marker_len..].trim().is_empty() {
                in_fence = None;
            }
            continue;
        }
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            let f_char = trimmed.chars().next().unwrap_or('`');
            let f_len = trimmed.chars().take_while(|c| *c == f_char).count();
            let info_rest = &trimmed[f_len..];
            if f_len >= 3 && !(f_char == '`' && info_rest.contains('`')) {
                in_fence = Some((f_char, f_len));
                continue;
            }
        }

        let bytes = line.as_bytes();
        let mut cursor = 0usize;
        while cursor < bytes.len() {
            // 跳过行内单/多反引号代码，避免误将代码示例中的 `[a](b.md)` 识别为引用关系
            if bytes[cursor] == b'`' {
                let mut tick_count = 0usize;
                while cursor + tick_count < bytes.len() && bytes[cursor + tick_count] == b'`' {
                    tick_count += 1;
                }
                let mut search = cursor + tick_count;
                let mut found_end: Option<usize> = None;
                while search < bytes.len() {
                    if bytes[search] == b'`' {
                        let mut close_ticks = 0usize;
                        while search + close_ticks < bytes.len()
                            && bytes[search + close_ticks] == b'`'
                        {
                            close_ticks += 1;
                        }
                        if close_ticks == tick_count {
                            found_end = Some(search + close_ticks);
                            break;
                        }
                        search += close_ticks;
                        continue;
                    }
                    search += 1;
                }
                cursor = found_end.unwrap_or(cursor + tick_count);
                continue;
            }
            if bytes[cursor] == b']' && cursor + 1 < bytes.len() && bytes[cursor + 1] == b'(' {
                let is_img = is_markdown_image_link_prefix(bytes, cursor);
                if !is_img {
                    if let Some(close_rel) = find_md_link_close_paren(&line[cursor + 2..]) {
                        let raw_inside = &line[cursor + 2..cursor + 2 + close_rel];
                        let (inner_unwrapped, _) = split_md_link_target_and_title(raw_inside);
                        let path_part = match inner_unwrapped.find('#') {
                            Some(idx) => &inner_unwrapped[..idx],
                            None => inner_unwrapped,
                        };
                        if let Some(target_rel) = resolve_relative_doc_target(
                            from_doc_rel,
                            path_part,
                            allow_markdown_ext,
                        ) {
                            targets.push(target_rel);
                        }
                        cursor += 2 + close_rel + 1;
                        continue;
                    }
                }
            }
            let ch = line[cursor..].chars().next().unwrap();
            cursor += ch.len_utf8();
        }
    }

    targets
}

/// 根据源文档路径与目标文档路径计算便携相对 `.md` 路径（对空格与括号执行安全编码）
fn compute_relative_md_path(from_doc_rel: &str, to_doc_rel: &str) -> String {
    let from_dir: Vec<&str> = match from_doc_rel.rsplit_once('/') {
        Some((p, _)) => p.split('/').filter(|s| !s.is_empty()).collect(),
        None => Vec::new(),
    };
    let to_parts: Vec<&str> = to_doc_rel.split('/').filter(|s| !s.is_empty()).collect();
    let mut common = 0usize;
    while common < from_dir.len()
        && common + 1 < to_parts.len()
        && from_dir[common].eq_ignore_ascii_case(to_parts[common])
    {
        common += 1;
    }
    let up_count = from_dir.len().saturating_sub(common);
    let mut rel_parts: Vec<String> = Vec::new();
    if up_count == 0 {
        rel_parts.push(".".to_string());
    } else {
        for _ in 0..up_count {
            rel_parts.push("..".to_string());
        }
    }
    for seg in &to_parts[common..] {
        rel_parts.push(encode_md_link_segment(seg));
    }
    rel_parts.join("/")
}

/// 将旧文档或文件夹下的路径映射为新路径（兼容大小写不敏感文件系统；未命中则返回 None）
fn map_renamed_doc_rel(
    candidate: &str,
    old_norm: &str,
    new_norm: &str,
    is_dir: bool,
) -> Option<String> {
    if !is_dir {
        if candidate.to_lowercase() == old_norm.to_lowercase() {
            return Some(new_norm.to_string());
        }
        return None;
    }
    let prefix = format!("{old_norm}/");
    if let Some(rest) = candidate.strip_prefix(&prefix) {
        return Some(format!("{new_norm}/{rest}"));
    }
    // 按 `/` 路径段大小写不敏感匹配，彻底避免 Unicode 变长大小写转换引发字节切片 panic
    let old_segs: Vec<&str> = old_norm.split('/').collect();
    let cand_segs: Vec<&str> = candidate.split('/').collect();
    if cand_segs.len() > old_segs.len()
        && old_segs
            .iter()
            .zip(cand_segs.iter())
            .all(|(a, b)| a.to_lowercase() == b.to_lowercase())
    {
        let rest = cand_segs[old_segs.len()..].join("/");
        return Some(format!("{new_norm}/{rest}"));
    }
    None
}

/// 查找 Markdown 链接 `](...)` 真正匹配的闭合右括号位置（支持 `<含空格路径>`、路径内成对括号如 `文档 (2).md` 及引号标题内括号）
fn find_md_link_close_paren(slice: &str) -> Option<usize> {
    let bytes = slice.as_bytes();
    let mut idx = 0usize;
    let mut paren_depth = 0usize;
    let mut in_angle = false;
    let mut quote_char: Option<u8> = None;

    while idx < bytes.len() {
        let b = bytes[idx];
        if b == b'\\' && idx + 1 < bytes.len() {
            idx += 2;
            continue;
        }
        if let Some(q) = quote_char {
            if b == q {
                quote_char = None;
            }
            idx += 1;
            continue;
        }
        if in_angle {
            if b == b'>' {
                in_angle = false;
            }
            idx += 1;
            continue;
        }
        if idx == 0 && b == b'<' {
            in_angle = true;
            idx += 1;
            continue;
        }
        if (b == b'"' || b == b'\'') && idx > 0 && (bytes[idx - 1] == b' ' || bytes[idx - 1] == b'\t') {
            quote_char = Some(b);
            idx += 1;
            continue;
        }
        if b == b'(' {
            paren_depth += 1;
        } else if b == b')' {
            if paren_depth == 0 {
                return Some(idx);
            }
            paren_depth -= 1;
        }
        idx += 1;
    }
    None
}

/// 改写单篇文档中的相对 `.md` 链接（严格跳过围栏代码块与图片语法）
fn rewrite_md_links_in_content(
    content: &str,
    old_self_rel: &str,
    new_self_rel: &str,
    old_norm: &str,
    new_norm: &str,
    is_dir: bool,
) -> Option<String> {
    let mut changed = false;
    let mut out_lines: Vec<String> = Vec::new();
    let mut in_fence: Option<(char, usize)> = None;

    for line in content.split('\n') {
        let trimmed = line.trim_start();
        if let Some((f_char, f_len)) = in_fence {
            out_lines.push(line.to_string());
            let marker_len = trimmed.chars().take_while(|c| *c == f_char).count();
            if marker_len >= f_len && trimmed[marker_len..].trim().is_empty() {
                in_fence = None;
            }
            continue;
        }
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            let f_char = trimmed.chars().next().unwrap_or('`');
            let f_len = trimmed.chars().take_while(|c| *c == f_char).count();
            // 遵循 CommonMark 规范：反引号围栏 info 字符串不能再包含反引号，避免单行 ```code``` 误开未闭合围栏
            let info_rest = &trimmed[f_len..];
            if f_len >= 3 && !(f_char == '`' && info_rest.contains('`')) {
                in_fence = Some((f_char, f_len));
                out_lines.push(line.to_string());
                continue;
            }
        }

        let bytes = line.as_bytes();
        let mut cursor = 0usize;
        let mut rebuilt = String::with_capacity(line.len());
        while cursor < bytes.len() {
            // 严格跳过行内代码（支持单反引号与多反引号定界），防止误改代码示例中的 `[a](b.md)`
            if bytes[cursor] == b'`' {
                let mut tick_count = 0usize;
                while cursor + tick_count < bytes.len() && bytes[cursor + tick_count] == b'`' {
                    tick_count += 1;
                }
                let mut search = cursor + tick_count;
                let mut found_end: Option<usize> = None;
                while search < bytes.len() {
                    if bytes[search] == b'`' {
                        let mut close_ticks = 0usize;
                        while search + close_ticks < bytes.len()
                            && bytes[search + close_ticks] == b'`'
                        {
                            close_ticks += 1;
                        }
                        if close_ticks == tick_count {
                            found_end = Some(search + close_ticks);
                            break;
                        }
                        search += close_ticks;
                        continue;
                    }
                    search += 1;
                }
                let next_pos = found_end.unwrap_or(cursor + tick_count);
                rebuilt.push_str(&line[cursor..next_pos]);
                cursor = next_pos;
                continue;
            }
            if bytes[cursor] == b']' && cursor + 1 < bytes.len() && bytes[cursor + 1] == b'(' {
                // 确认不是图片语法 `![...](...)`
                let prefix_slice = &line[..cursor];
                let is_img = prefix_slice
                    .rfind('[')
                    .map(|open_idx| open_idx > 0 && bytes[open_idx - 1] == b'!')
                    .unwrap_or(false);
                if !is_img {
                    if let Some(close_rel) = find_md_link_close_paren(&line[cursor + 2..]) {
                        let raw_inside = &line[cursor + 2..cursor + 2 + close_rel];
                        let trimmed_inside = raw_inside.trim();
                        let (inner_unwrapped, opt_title) =
                            split_md_link_target_and_title(trimmed_inside);
                        let (path_part, anchor_part) = match inner_unwrapped.find('#') {
                            Some(idx) => (&inner_unwrapped[..idx], Some(&inner_unwrapped[idx..])),
                            None => (inner_unwrapped, None),
                        };
                        if let Some(old_target) = resolve_relative_md_target(old_self_rel, path_part)
                        {
                            let mapped_target = map_renamed_doc_rel(
                                &old_target,
                                old_norm,
                                new_norm,
                                is_dir,
                            );
                            let old_self_parent =
                                old_self_rel.rsplit_once('/').map(|(p, _)| p).unwrap_or("");
                            let new_self_parent =
                                new_self_rel.rsplit_once('/').map(|(p, _)| p).unwrap_or("");
                            let self_dir_moved = old_self_parent != new_self_parent;

                            // 仅当目标确实被重命名/移动或当前文档所在目录发生变更时才改写，绝不误改全库无关文档
                            if mapped_target.is_some() || self_dir_moved {
                                let new_target = mapped_target.unwrap_or(old_target);
                                let mut next_href =
                                    compute_relative_md_path(new_self_rel, &new_target);
                                if let Some(anchor) = anchor_part {
                                    next_href.push_str(anchor);
                                }
                                let formatted = match opt_title {
                                    Some(t) => format!("{next_href} {t}"),
                                    None => next_href,
                                };
                                if formatted != trimmed_inside {
                                    changed = true;
                                    rebuilt.push_str("](");
                                    rebuilt.push_str(&formatted);
                                    rebuilt.push(')');
                                    cursor += 2 + close_rel + 1;
                                    continue;
                                }
                            }
                        }
                    }
                }
            }
            let ch = line[cursor..].chars().next().unwrap();
            rebuilt.push(ch);
            cursor += ch.len_utf8();
        }
        out_lines.push(rebuilt);
    }

    if !changed {
        return None;
    }
    Some(out_lines.join("\n"))
}

/// 文档或文件夹重命名/移动后，扫描全知识库自动同步更新所有受影响的相对 `.md` 链接并返回被改写的文档路径列表
fn rewrite_doc_relative_links_on_rename(
    data_dir: &Path,
    old_norm: &str,
    new_norm: &str,
    is_dir: bool,
    tracker: &SelfWriteTracker,
) -> Vec<String> {
    let mut rewritten_paths: Vec<String> = Vec::new();
    let Ok(entries) = list_docs_tree(data_dir) else {
        return rewritten_paths;
    };
    let root = docs_root(data_dir);
    let new_prefix = format!("{new_norm}/");

    for entry in entries {
        if entry.is_dir || !is_md_path(&entry.rel_path) {
            continue;
        }
        let new_self_rel = entry.rel_path.clone();
        // 反推该文件移动前的旧相对路径（用于重算自身内部指向外部未移动文档的相对路径）
        let old_self_rel = if !is_dir && new_self_rel == new_norm {
            old_norm.to_string()
        } else if is_dir && new_self_rel.starts_with(&new_prefix) {
            format!("{old_norm}/{}", &new_self_rel[new_prefix.len()..])
        } else {
            new_self_rel.clone()
        };

        let full = root.join(new_self_rel.replace('/', std::path::MAIN_SEPARATOR_STR));
        let Ok(content) = fs::read_to_string(&full) else {
            continue;
        };
        if let Some(rewritten) = rewrite_md_links_in_content(
            &content,
            &old_self_rel,
            &new_self_rel,
            old_norm,
            new_norm,
            is_dir,
        ) {
            tracker.record(&full);
            if atomic_write_text(&full, &rewritten).is_ok() {
                rewritten_paths.push(new_self_rel);
            }
            tracker.record(&full);
        }
    }
    rewritten_paths
}

/// 生成单篇文档在本机物理隔离缓存目录下的历史快照目录路径
fn doc_history_bucket_dir(cache_dir: &Path, data_dir: &Path, rel_path: &str) -> PathBuf {
    let mut hasher = Sha256::new();
    hasher.update(data_dir.to_string_lossy().as_bytes());
    hasher.update(b"::");
    hasher.update(rel_path.as_bytes());
    let digest = format!("{:x}", hasher.finalize());
    cache_dir.join("doc-history").join(&digest[..24])
}

/// 在写入文档后自动记录单篇轻量本地历史快照（30 秒内微小改动合并、同内容哈希去重、单篇最多保留 20 份）
pub fn record_doc_history_snapshot(
    cache_dir: &Path,
    data_dir: &Path,
    rel_path: &str,
    content: &str,
) {
    record_doc_history_snapshot_with_options(cache_dir, data_dir, rel_path, content, false);
}

/// 带受保护快照开关的本地历史快照写入（`force_snapshot` 为 `true` 时写入 `_keep` 保护标记并跳过 30 秒微小改动合并）
pub fn record_doc_history_snapshot_with_options(
    cache_dir: &Path,
    data_dir: &Path,
    rel_path: &str,
    content: &str,
    force_snapshot: bool,
) {
    const MAX_HISTORY_PER_DOC: usize = 20;
    const COALESCE_WINDOW_MS: u64 = 30_000;
    const MAX_SNAPSHOT_BYTES: usize = 4 * 1024 * 1024;

    if content.is_empty() || content.len() > MAX_SNAPSHOT_BYTES {
        return;
    }
    let bucket = doc_history_bucket_dir(cache_dir, data_dir, rel_path);
    if fs::create_dir_all(&bucket).is_err() {
        return;
    }

    let mut hasher = Sha256::new();
    hasher.update(content.as_bytes());
    let short_hash = format!("{:x}", hasher.finalize())[..8].to_string();
    let now_ms = system_time_ms(SystemTime::now());

    let mut existing: Vec<(u64, String, PathBuf, u64)> = Vec::new();
    if let Ok(rd) = fs::read_dir(&bucket) {
        for entry in rd.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if !name.ends_with(".md") {
                continue;
            }
            let stem = name.trim_end_matches(".md");
            let Some((ts_str, hash_part)) = stem.split_once('_') else {
                continue;
            };
            if let Ok(ts) = ts_str.parse::<u64>() {
                let len = entry.metadata().map(|m| m.len()).unwrap_or(0);
                existing.push((ts, hash_part.to_string(), path, len));
            }
        }
    }
    existing.sort_by_key(|item| item.0);

    if let Some((last_ts, last_hash, last_path, last_len)) = existing.last() {
        let last_hash_base = last_hash.split('_').next().unwrap_or(last_hash.as_str());
        let last_protected = last_hash.ends_with("_keep");
        if last_hash_base == short_hash.as_str() {
            // 若本次请求强制保留快照而上一份未打保护标记，原地补标 `_keep` 防止后续 30 秒自动保存将其误合并
            if force_snapshot && !last_protected {
                let protected_dest = bucket.join(format!("{last_ts}_{short_hash}_keep.md"));
                let _ = fs::rename(last_path, protected_dest);
            }
            return;
        }
        let len_diff = last_len.abs_diff(content.len() as u64);
        if !force_snapshot
            && !last_protected
            && now_ms.saturating_sub(*last_ts) < COALESCE_WINDOW_MS
            && len_diff < 40
        {
            let _ = fs::remove_file(last_path);
            existing.pop();
        }
    }

    let file_name = if force_snapshot {
        format!("{now_ms}_{short_hash}_keep.md")
    } else {
        format!("{now_ms}_{short_hash}.md")
    };
    let dest = bucket.join(&file_name);
    let _ = atomic_write_text(&dest, content);

    // 超出单篇上限 20 份时删除最旧历史
    while existing.len() + 1 > MAX_HISTORY_PER_DOC {
        let oldest = existing.remove(0);
        let _ = fs::remove_file(oldest.2);
    }

    // 约束全库本地历史缓存总桶数与总字节上限，避免长期使用占用过多本机磁盘
    prune_doc_history_global_cache(cache_dir);
}

/// 约束 `<app_cache_dir>/doc-history/` 全局体积上限（最多 200 个文档桶且总容量 <= 64 MB）
fn prune_doc_history_global_cache(cache_dir: &Path) {
    const MAX_HISTORY_BUCKETS: usize = 200;
    const MAX_TOTAL_HISTORY_BYTES: u64 = 64 * 1024 * 1024;

    let root = cache_dir.join("doc-history");
    let Ok(rd) = fs::read_dir(&root) else {
        return;
    };
    let mut buckets: Vec<(u64, u64, PathBuf)> = Vec::new();
    let mut total_bytes: u64 = 0;

    for entry in rd.flatten() {
        let dir_path = entry.path();
        if !dir_path.is_dir() {
            continue;
        }
        let mut dir_bytes: u64 = 0;
        let mut latest_mtime: u64 = 0;
        if let Ok(sub_rd) = fs::read_dir(&dir_path) {
            for sub in sub_rd.flatten() {
                if let Ok(meta) = sub.metadata() {
                    if meta.is_file() {
                        dir_bytes = dir_bytes.saturating_add(meta.len());
                        if let Ok(mt) = meta.modified() {
                            latest_mtime = latest_mtime.max(system_time_ms(mt));
                        }
                    }
                }
            }
        }
        total_bytes = total_bytes.saturating_add(dir_bytes);
        buckets.push((latest_mtime, dir_bytes, dir_path));
    }

    if buckets.len() <= MAX_HISTORY_BUCKETS && total_bytes <= MAX_TOTAL_HISTORY_BYTES {
        return;
    }
    buckets.sort_by_key(|item| item.0);
    let mut remaining = buckets.len();
    for (_mtime, dir_bytes, dir_path) in buckets {
        if remaining <= MAX_HISTORY_BUCKETS && total_bytes <= MAX_TOTAL_HISTORY_BYTES {
            break;
        }
        if fs::remove_dir_all(&dir_path).is_ok() {
            remaining = remaining.saturating_sub(1);
            total_bytes = total_bytes.saturating_sub(dir_bytes);
        }
    }
}

/// 文档或文件夹重命名/移动后，同步迁移对应单篇历史快照桶，防止改名导致历史记录丢失
pub fn migrate_doc_history_on_rename(
    cache_dir: &Path,
    data_dir: &Path,
    old_rel_path: &str,
    new_rel_path: &str,
    moved_docs_new_rels: &[String],
) {
    let Ok((old_norm, _)) = resolve_doc_path(data_dir, old_rel_path) else {
        return;
    };
    let Ok((new_norm, _)) = resolve_doc_path(data_dir, new_rel_path) else {
        return;
    };
    if old_norm == new_norm {
        return;
    }

    let move_bucket = |old_doc: &str, new_doc: &str| {
        let src_dir = doc_history_bucket_dir(cache_dir, data_dir, old_doc);
        if !src_dir.is_dir() {
            return;
        }
        let dst_dir = doc_history_bucket_dir(cache_dir, data_dir, new_doc);
        if src_dir == dst_dir {
            return;
        }
        if dst_dir.exists() {
            let _ = fs::remove_dir_all(&dst_dir);
        }
        let _ = fs::rename(&src_dir, &dst_dir);
    };

    if moved_docs_new_rels.is_empty() {
        move_bucket(&old_norm, &new_norm);
        return;
    }
    let new_prefix = format!("{new_norm}/");
    for new_doc in moved_docs_new_rels {
        if new_doc == &new_norm {
            move_bucket(&old_norm, new_doc);
        } else if let Some(rest) = new_doc.strip_prefix(&new_prefix) {
            let old_doc = format!("{old_norm}/{rest}");
            move_bucket(&old_doc, new_doc);
        }
    }
}

/// 列出单篇文档的全部本地历史快照元数据（按保存时间倒序）
pub fn list_doc_history(
    cache_dir: &Path,
    data_dir: &Path,
    rel_path: &str,
) -> Result<Vec<DocHistoryEntry>, String> {
    let (norm, _) = resolve_doc_path(data_dir, rel_path)?;
    let bucket = doc_history_bucket_dir(cache_dir, data_dir, &norm);
    if !bucket.is_dir() {
        return Ok(Vec::new());
    }
    let mut items: Vec<DocHistoryEntry> = Vec::new();
    let rd = fs::read_dir(&bucket).map_err(|e| format!("读取历史快照目录失败: {e}"))?;
    for entry in rd.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name.ends_with(".md") {
            continue;
        }
        let stem = name.trim_end_matches(".md");
        let Some((ts_str, _)) = stem.split_once('_') else {
            continue;
        };
        let Ok(saved_at) = ts_str.parse::<u64>() else {
            continue;
        };
        let byte_len = entry.metadata().map(|m| m.len()).unwrap_or(0);
        let preview = fs::read_to_string(&path)
            .ok()
            .and_then(|txt| {
                txt.lines()
                    .map(str::trim)
                    .find(|l| !l.is_empty() && *l != "---")
                    .map(|l| l.chars().take(72).collect::<String>())
            })
            .unwrap_or_default();
        items.push(DocHistoryEntry {
            id: name.to_string(),
            saved_at,
            byte_len,
            preview,
        });
    }
    items.sort_by(|a, b| b.saved_at.cmp(&a.saved_at));
    Ok(items)
}

/// 读取单篇文档指定历史快照的完整 Markdown 原文（严格防路径穿越校验）
pub fn read_doc_history_snapshot(
    cache_dir: &Path,
    data_dir: &Path,
    rel_path: &str,
    snapshot_id: &str,
) -> Result<String, String> {
    let (norm, _) = resolve_doc_path(data_dir, rel_path)?;
    let clean_id = snapshot_id.trim();
    if clean_id.is_empty()
        || !clean_id.ends_with(".md")
        || clean_id.contains('/')
        || clean_id.contains('\\')
        || clean_id.contains("..")
        || !clean_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-')
    {
        return Err("无效的历史快照标识".to_string());
    }
    let path = doc_history_bucket_dir(cache_dir, data_dir, &norm).join(clean_id);
    fs::read_to_string(&path).map_err(|e| format!("读取历史快照失败: {e}"))
}

/// 重命名/移动文档或文件夹，同时返回新路径及被自动同步改链的文档路径集合
pub fn rename_doc_entry_with_rewrites(
    data_dir: &Path,
    old_rel_path: &str,
    new_rel_path: &str,
    tracker: &SelfWriteTracker,
) -> Result<(String, Vec<String>), String> {
    let (old_norm, old_full) = resolve_doc_path(data_dir, old_rel_path)?;
    let (new_norm, new_full) = resolve_doc_path(data_dir, new_rel_path)?;

    if !old_full.exists() {
        return Err(format!("源文件或文件夹不存在：{old_norm}"));
    }
    if old_norm == new_norm {
        return Ok((new_norm, Vec::new()));
    }
    let is_dir = old_full.is_dir();
    if !is_dir {
        if is_pdf_path(&old_norm) {
            ensure_pdf_extension(&new_norm)?;
        } else {
            ensure_md_extension(&new_norm)?;
        }
    }
    let old_lower = old_norm.to_lowercase();
    let new_lower = new_norm.to_lowercase();
    // 兼容 macOS/Windows 大小写不敏感文件系统，按小写前缀校验禁止文件夹移入自身子目录
    if is_dir
        && (new_norm == old_norm
            || new_norm.starts_with(&format!("{old_norm}/"))
            || new_lower.starts_with(&format!("{old_lower}/")))
    {
        return Err("不能将文件夹移动到自身子目录内".to_string());
    }
    // Allow case-only rename on case-insensitive filesystems (macOS/Windows)
    let case_only_rename = old_lower == new_lower;
    if new_full.exists() && !case_only_rename {
        return Err(format!("目标已存在：{new_norm}"));
    }

    let old_depth = old_norm.matches('/').count();
    let new_depth = new_norm.matches('/').count();

    if let Some(parent) = new_full.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目标目录失败: {e}"))?;
    }

    tracker.record(&old_full);
    tracker.record(&new_full);

    if case_only_rename {
        let seq = RENAME_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let tmp = old_full.with_extension(format!(
            "anchor_rename_{}_{}.tmp",
            std::process::id(),
            seq
        ));
        fs::rename(&old_full, &tmp).map_err(|e| format!("重命名失败: {e}"))?;
        if let Err(e) = fs::rename(&tmp, &new_full) {
            let _ = fs::rename(&tmp, &old_full);
            return Err(format!("重命名失败: {e}"));
        }
    } else {
        fs::rename(&old_full, &new_full).map_err(|e| format!("移动/重命名失败: {e}"))?;
    }

    // 跨目录层级移动时同步修正文档正文中 `attachments/` 的相对路径前缀
    if old_depth != new_depth {
        fix_moved_docs_attachment_paths(&docs_root(data_dir), &new_full, tracker);
    }

    // 同步自动修正全知识库内指向被移动/重命名文档的相对 `.md` 链接
    let rewritten_paths =
        rewrite_doc_relative_links_on_rename(data_dir, &old_norm, &new_norm, is_dir, tracker);

    Ok((new_norm, rewritten_paths))
}

/// 将文件或文件夹移至系统废纸篓 / 回收站（绝不静默降级为永久删除）
pub fn move_path_to_os_trash(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        let mut ctx = trash::TrashContext::new();
        // 使用 NSFileManager 系统文件接口，避免默认 Finder AppleScript 弹出「控制访达」授权提示
        ctx.set_delete_method(DeleteMethod::NsFileManager);
        ctx.delete(path)
            .map_err(|e| format!("移至废纸篓失败（原文件已保留）：{e}"))
    }
    #[cfg(not(target_os = "macos"))]
    {
        trash::delete(path).map_err(|e| format!("移至回收站失败（原文件已保留）：{e}"))
    }
}

/// 删除工作区知识库文档或文件夹（统一移至系统回收站，回收失败直接报错不永久删除）
pub fn delete_doc_entry(
    data_dir: &Path,
    rel_path: &str,
    tracker: &SelfWriteTracker,
) -> Result<(), String> {
    let root = ResolvedDocRoot::Workspace {
        data_dir: data_dir.to_path_buf(),
        docs_root: docs_root(data_dir),
    };
    delete_doc_entry_in_root(&root, rel_path, tracker)
}

/// 按指定根删除文档或文件夹（可注入删除回调，便于单测验证失败不降级且不污染本机回收站）
pub fn delete_doc_entry_in_root_with<F>(
    root: &ResolvedDocRoot,
    rel_path: &str,
    tracker: &SelfWriteTracker,
    deleter: F,
) -> Result<(), String>
where
    F: FnOnce(&Path) -> Result<(), String>,
{
    let (_, full) = resolve_doc_path_in_root(root, rel_path)?;
    if !full.exists() {
        return Ok(());
    }
    tracker.record(&full);
    deleter(&full)?;
    tracker.record(&full);
    Ok(())
}

/// 按指定根将知识库文档或文件夹移至系统回收站
pub fn delete_doc_entry_in_root(
    root: &ResolvedDocRoot,
    rel_path: &str,
    tracker: &SelfWriteTracker,
) -> Result<(), String> {
    delete_doc_entry_in_root_with(root, rel_path, tracker, move_path_to_os_trash)
}

pub fn import_md_file_into_dir(
    data_dir: &Path,
    source: &Path,
    target_dir_rel: &str,
    tracker: &SelfWriteTracker,
) -> Result<DocEntry, String> {
    if !source.exists() || !source.is_file() {
        return Err(format!("源文件不存在：{}", source.display()));
    }
    let raw_name = source
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "无法识别导入文件名".to_string())?;
    let raw_lower = raw_name.to_lowercase();
    let is_pdf_source = raw_lower.ends_with(".pdf");
    let stem = if is_pdf_source {
        &raw_name[..raw_name.len() - ".pdf".len()]
    } else if let Some(s) = raw_name.strip_suffix(".md").or_else(|| raw_name.strip_suffix(".MD")) {
        s
    } else if raw_lower.ends_with(".markdown") {
        &raw_name[..raw_name.len() - ".markdown".len()]
    } else if raw_lower.ends_with(".md") {
        &raw_name[..raw_name.len() - ".md".len()]
    } else {
        raw_name
    };
    let clean_stem: String = stem
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0')
                || c.is_control()
            {
                '-'
            } else {
                c
            }
        })
        .collect::<String>()
        .trim()
        // 同步剥离前导与尾随 `.`，避免导入 `.` 开头文件被路径安全校验拒绝
        .trim_matches('.')
        .trim()
        .to_string();
    let base_stem = if clean_stem.is_empty() {
        "imported-doc".to_string()
    } else {
        clean_stem
    };

    let (dir_norm, dir_full) = resolve_doc_dir_path(data_dir, target_dir_rel)?;
    fs::create_dir_all(&dir_full).map_err(|e| format!("创建目标目录失败: {e}"))?;

    let target_ext = if is_pdf_source { "pdf" } else { "md" };
    let mut candidate_name = format!("{base_stem}.{target_ext}");
    let mut counter = 1usize;
    while dir_full.join(&candidate_name).exists() {
        candidate_name = format!("{base_stem}-{counter}.{target_ext}");
        counter += 1;
    }

    let rel_path = if dir_norm.is_empty() {
        candidate_name.clone()
    } else {
        format!("{dir_norm}/{candidate_name}")
    };
    if is_pdf_source {
        let dest_full = dir_full.join(&candidate_name);
        tracker.record(&dest_full);
        fs::copy(source, &dest_full)
            .map_err(|e| format!("导入 PDF 文件 {} 失败: {e}", source.display()))?;
        tracker.record(&dest_full);
        let size = fs::metadata(&dest_full).map(|m| m.len()).unwrap_or(0);
        let updated_at = file_updated_ms(&dest_full);
        return Ok(DocEntry {
            rel_path,
            name: candidate_name,
            is_dir: false,
            updated_at,
            size,
            has_assets: None,
        });
    }
    let content = fs::read_to_string(source)
        .map_err(|e| format!("读取导入文件 {} 失败（仅支持 UTF-8 文本）: {e}", source.display()))?;
    let saved = write_doc_file(data_dir, &rel_path, &content, tracker)?;
    Ok(DocEntry {
        rel_path: saved.rel_path,
        name: candidate_name,
        is_dir: false,
        updated_at: saved.updated_at,
        size: saved.content.len() as u64,
        has_assets: None,
    })
}

fn sanitize_segment_name(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0')
                || c.is_control()
            {
                '-'
            } else {
                c
            }
        })
        .collect::<String>()
        .trim()
        .trim_start_matches('.')
        .trim_end_matches('.')
        .trim()
        .to_string();
    if cleaned.is_empty() {
        fallback.to_string()
    } else {
        cleaned
    }
}

fn is_skipped_import_dir(name: &str) -> bool {
    name.starts_with('.')
        || matches!(
            name,
            "node_modules" | "target" | "dist" | "build" | "__pycache__"
        )
}

fn collect_md_files_recursive(
    root: &Path,
    current: &Path,
    rel_dirs: &mut Vec<String>,
    out_files: &mut Vec<(Vec<String>, PathBuf)>,
    skipped_count: &mut usize,
) {
    let Ok(read_dir) = fs::read_dir(current) else {
        return;
    };
    let mut entries: Vec<fs::DirEntry> = read_dir.flatten().collect();
    entries.sort_by_key(|e| e.file_name());

    for entry in entries {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            *skipped_count += 1;
            continue;
        }
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if ft.is_dir() {
            if is_skipped_import_dir(name) {
                continue;
            }
            let safe_dir = sanitize_segment_name(name, "folder");
            rel_dirs.push(safe_dir);
            collect_md_files_recursive(root, &path, rel_dirs, out_files, skipped_count);
            rel_dirs.pop();
        } else if ft.is_file() {
            if name.starts_with('.') {
                continue;
            }
            let lower = name.to_lowercase();
            if lower.ends_with(".md") || lower.ends_with(".markdown") || lower.ends_with(".pdf") {
                out_files.push((rel_dirs.clone(), path));
            } else {
                *skipped_count += 1;
            }
        }
    }
}

/// Recursively imports all UTF-8 `.md`/`.markdown` files from `source_dir` into
/// `<dataDir>/docs/<target_dir_rel>/<source_dir_name>/`, preserving nested folder hierarchy.
pub fn import_md_folder_into_dir(
    data_dir: &Path,
    source_dir: &Path,
    target_dir_rel: &str,
    tracker: &SelfWriteTracker,
) -> Result<FolderImportResult, String> {
    if !source_dir.exists() || !source_dir.is_dir() {
        return Err(format!("源文件夹不存在：{}", source_dir.display()));
    }

    // Prevent importing `<dataDir>/docs` into itself (or ancestor/descendant overlap)
    let docs_dir = docs_root(data_dir);
    if let (Ok(src_canon), Ok(docs_canon)) = (fs::canonicalize(source_dir), fs::canonicalize(&docs_dir)) {
        if src_canon.starts_with(&docs_canon) || docs_canon.starts_with(&src_canon) {
            return Err("不能将知识库工作区目录本身或其父级目录直接导入".to_string());
        }
    }

    let mut md_files: Vec<(Vec<String>, PathBuf)> = Vec::new();
    let mut rel_dirs: Vec<String> = Vec::new();
    let mut skipped_count = 0usize;
    collect_md_files_recursive(
        source_dir,
        source_dir,
        &mut rel_dirs,
        &mut md_files,
        &mut skipped_count,
    );

    if md_files.is_empty() {
        return Ok(FolderImportResult {
            root_folder_rel_path: String::new(),
            imported_docs: Vec::new(),
            skipped_count,
        });
    }

    let raw_folder_name = source_dir
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("imported-folder");
    let base_folder = sanitize_segment_name(raw_folder_name, "imported-folder");

    let (parent_norm, parent_full) = resolve_doc_dir_path(data_dir, target_dir_rel)?;
    fs::create_dir_all(&parent_full).map_err(|e| format!("创建目标目录失败: {e}"))?;

    let mut folder_name = base_folder.clone();
    let mut counter = 1usize;
    while parent_full.join(&folder_name).exists() {
        folder_name = format!("{base_folder}-{counter}");
        counter += 1;
    }

    let root_folder_rel = if parent_norm.is_empty() {
        folder_name.clone()
    } else {
        format!("{parent_norm}/{folder_name}")
    };
    create_doc_folder(data_dir, &root_folder_rel, tracker)?;

    let mut imported_docs = Vec::new();
    for (sub_dirs, file_path) in md_files {
        let dest_dir_rel = if sub_dirs.is_empty() {
            root_folder_rel.clone()
        } else {
            format!("{root_folder_rel}/{}", sub_dirs.join("/"))
        };
        match import_md_file_into_dir(data_dir, &file_path, &dest_dir_rel, tracker) {
            Ok(entry) => imported_docs.push(entry),
            Err(_) => skipped_count += 1,
        }
    }

    Ok(FolderImportResult {
        root_folder_rel_path: root_folder_rel,
        imported_docs,
        skipped_count,
    })
}

/// Imports a mixed batch of external OS paths (`.md`/`.markdown` files and/or folders)
/// into `<dataDir>/docs/<target_dir_rel>/`. Non-Markdown files are safely skipped.
pub fn import_doc_paths_into_dir(
    data_dir: &Path,
    sources: &[PathBuf],
    target_dir_rel: &str,
    tracker: &SelfWriteTracker,
) -> Result<PathsImportResult, String> {
    let mut imported_docs = Vec::new();
    let mut imported_folders = Vec::new();
    let mut skipped_count = 0usize;

    for src in sources {
        if !src.exists() {
            skipped_count += 1;
            continue;
        }
        if src.is_dir() {
            let res = import_md_folder_into_dir(data_dir, src, target_dir_rel, tracker)?;
            skipped_count += res.skipped_count;
            if !res.root_folder_rel_path.is_empty() {
                imported_folders.push(res.root_folder_rel_path);
            }
            imported_docs.extend(res.imported_docs);
        } else if src.is_file() {
            let is_supported = src
                .file_name()
                .and_then(|n| n.to_str())
                .map(|n| {
                    let lower = n.to_lowercase();
                    lower.ends_with(".md")
                        || lower.ends_with(".markdown")
                        || lower.ends_with(".pdf")
                })
                .unwrap_or(false);
            if !is_supported {
                skipped_count += 1;
                continue;
            }
            match import_md_file_into_dir(data_dir, src, target_dir_rel, tracker) {
                Ok(entry) => imported_docs.push(entry),
                Err(_) => skipped_count += 1,
            }
        } else {
            skipped_count += 1;
        }
    }

    Ok(PathsImportResult {
        imported_docs,
        imported_folders,
        skipped_count,
    })
}

/// 去除文档扩展名并转小写，供标题相关性打分使用
fn lowercase_doc_stem(name: &str) -> String {
    let lower = name.to_lowercase();
    if let Some(stem) = lower.strip_suffix(".markdown") {
        stem.to_string()
    } else if let Some(stem) = lower.strip_suffix(".md") {
        stem.to_string()
    } else if let Some(stem) = lower.strip_suffix(".pdf") {
        stem.to_string()
    } else {
        lower
    }
}

/// 增量维护知识库内存索引并按标题/路径/正文相关性打分排序返回命中文档
pub fn search_docs(data_dir: &Path, raw_query: &str, limit: usize) -> Result<Vec<DocSearchHit>, String> {
    let q = raw_query.trim().to_lowercase();
    if q.is_empty() || limit == 0 {
        return Ok(Vec::new());
    }

    let entries: Vec<DocEntry> = list_docs_tree(data_dir)?
        .into_iter()
        .filter(|e| !e.is_dir)
        .collect();
    if entries.is_empty() {
        return Ok(Vec::new());
    }

    let root = docs_root(data_dir);
    let workspace_key = fs::canonicalize(&root).unwrap_or_else(|_| root.clone());
    let live_paths: HashSet<String> = entries.iter().map(|e| e.rel_path.clone()).collect();

    // 1. 短持锁筛出需要刷新或新增索引的文档（按 modified_ms + byte_len 精确判定失效）
    let stale_entries: Vec<DocEntry> = {
        let mut all_ws = docs_search_index()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if !all_ws.contains_key(&workspace_key) && all_ws.len() >= MAX_INDEXED_WORKSPACES {
            all_ws.clear();
        }
        let ws_map = all_ws.entry(workspace_key.clone()).or_default();
        ws_map.retain(|rel, _| live_paths.contains(rel));

        entries
            .iter()
            .filter(|entry| {
                match ws_map.get(&entry.rel_path) {
                    Some(cached) => {
                        cached.modified_ms != entry.updated_at || cached.byte_len != entry.size
                    }
                    None => true,
                }
            })
            .cloned()
            .collect()
    };

    // 2. 在锁外读取变更文档正文，避免并发检索时彼此阻塞
    if !stale_entries.is_empty() {
        let mut refreshed: Vec<(String, CachedDocIndexEntry)> = Vec::with_capacity(stale_entries.len());
        for entry in stale_entries {
            let full = root.join(entry.rel_path.replace('/', std::path::MAIN_SEPARATOR_STR));
            let content = if is_md_path(&entry.rel_path) && entry.size <= MAX_INDEXED_DOC_BYTES {
                fs::read_to_string(&full).unwrap_or_default()
            } else {
                String::new()
            };
            let content_lower = content.to_lowercase();
            let name_lower = entry.name.to_lowercase();
            let stem_lower = lowercase_doc_stem(&entry.name);
            let path_lower = entry.rel_path.to_lowercase();
            refreshed.push((
                entry.rel_path,
                CachedDocIndexEntry {
                    modified_ms: entry.updated_at,
                    byte_len: entry.size,
                    name_lower,
                    stem_lower,
                    path_lower,
                    content,
                    content_lower,
                },
            ));
        }

        let mut all_ws = docs_search_index()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if !all_ws.contains_key(&workspace_key) && all_ws.len() >= MAX_INDEXED_WORKSPACES {
            all_ws.clear();
        }
        let ws_map = all_ws.entry(workspace_key.clone()).or_default();
        for (rel, cached) in refreshed {
            // 仅回写仍存活且不旧于现有缓存的记录，避免并发检索时慢线程覆盖更新内容
            if !live_paths.contains(&rel) {
                continue;
            }
            let keep_existing = ws_map
                .get(&rel)
                .map(|cur| cur.modified_ms > cached.modified_ms)
                .unwrap_or(false);
            if !keep_existing {
                ws_map.insert(rel, cached);
            }
        }
    }

    // 3. 在内存索引中按累加相关性打分检索（标题匹配 + 路径匹配 + 正文命中及多次命中微调）
    let mut scored: Vec<(u16, u64, DocSearchHit)> = Vec::new();
    {
        let all_ws = docs_search_index()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(ws_map) = all_ws.get(&workspace_key) {
            for entry in &entries {
                let Some(cached) = ws_map.get(&entry.rel_path) else {
                    continue;
                };
                let mut score: u16 = 0;
                if cached.stem_lower == q || cached.name_lower == q {
                    score += 100;
                } else if cached.stem_lower.starts_with(&q) || cached.name_lower.starts_with(&q) {
                    score += 60;
                } else if cached.name_lower.contains(&q) {
                    score += 40;
                }
                if cached.path_lower.contains(&q) {
                    score += 20;
                }
                if !cached.content_lower.is_empty() && cached.content_lower.contains(&q) {
                    let extra_hits = cached
                        .content_lower
                        .matches(&q)
                        .take(16)
                        .count()
                        .saturating_sub(1)
                        .min(15) as u16;
                    score += 10 + extra_hits;
                }
                if score > 0 {
                    let snippet = extract_snippet(&cached.content, &q);
                    scored.push((
                        score,
                        entry.updated_at,
                        DocSearchHit {
                            rel_path: entry.rel_path.clone(),
                            name: entry.name.clone(),
                            snippet,
                            updated_at: entry.updated_at,
                            score,
                        },
                    ));
                }
            }
        }
    }

    scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    Ok(scored.into_iter().take(limit).map(|(_, _, hit)| hit).collect())
}

/// 从命中的正文行中围绕关键词居中截取最多 100 字符的上下文摘要（全字符索引，UTF-8 安全）
fn extract_snippet(content: &str, query_lower: &str) -> String {
    const MAX_SNIPPET_CHARS: usize = 100;
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let lower_line = trimmed.to_lowercase();
        if let Some(byte_idx) = lower_line.find(query_lower) {
            let chars: Vec<char> = trimmed.chars().collect();
            if chars.len() <= MAX_SNIPPET_CHARS {
                return trimmed.to_string();
            }
            let match_char_idx = lower_line[..byte_idx].chars().count().min(chars.len());
            let start = match_char_idx.saturating_sub(30);
            let end = (start + MAX_SNIPPET_CHARS).min(chars.len());
            let actual_start = end.saturating_sub(MAX_SNIPPET_CHARS);
            let mut out = String::new();
            if actual_start > 0 {
                out.push('…');
            }
            out.extend(chars[actual_start..end].iter());
            if end < chars.len() {
                out.push('…');
            }
            return out;
        }
    }
    content
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("")
        .chars()
        .take(MAX_SNIPPET_CHARS)
        .collect()
}

/// 校验外部根路径段（允许既有文件保留末尾空格/点，仅拦截隐藏项、路径穿越与非法分隔符）
fn is_forbidden_external_segment(seg: &str) -> bool {
    if seg.is_empty() || seg == "." || seg == ".." || seg.starts_with('.') {
        return true;
    }
    seg.chars().any(|c| {
        matches!(
            c,
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0'
        ) || c.is_control()
    })
}

/// 按指定根校验并解析文档或目录路径（工作区沿用严格规则，外部根放宽既有文件名兼容并严守根边界）
pub fn resolve_doc_path_in_root(
    root: &ResolvedDocRoot,
    rel_path: &str,
) -> Result<(String, PathBuf), String> {
    match root {
        ResolvedDocRoot::Workspace { data_dir, .. } => resolve_doc_path(data_dir, rel_path),
        ResolvedDocRoot::ExternalFile {
            file_name,
            file_path,
            ..
        } => {
            let trimmed = rel_path.trim().replace('\\', "/");
            let stripped = trimmed.trim_matches('/');
            if stripped.is_empty() || stripped.contains('/') || is_forbidden_external_segment(stripped)
            {
                return Err("单文件模式下文档路径非法".to_string());
            }
            let matched = if cfg!(any(target_os = "macos", target_os = "windows")) {
                stripped.to_lowercase() == file_name.to_lowercase()
            } else {
                stripped == file_name.as_str()
            };
            if !matched {
                return Err(format!("单文件模式下仅允许访问已打开的文档：{file_name}"));
            }
            Ok((file_name.clone(), file_path.clone()))
        }
        ResolvedDocRoot::ExternalFolder { root_dir, .. } => {
            let raw = rel_path.trim();
            if raw.starts_with('/') || raw.starts_with('\\') {
                return Err("文档路径必须是相对路径".to_string());
            }
            let trimmed = raw.replace('\\', "/");
            let stripped = trimmed.trim_end_matches('/');
            if stripped.is_empty() {
                return Err("文档路径不能为空".to_string());
            }
            let mut clean_segments: Vec<&str> = Vec::new();
            for seg in stripped.split('/') {
                if is_forbidden_external_segment(seg) {
                    return Err(format!("包含非法路径或文件名字符：{seg}"));
                }
                clean_segments.push(seg);
            }
            let normalized = clean_segments.join("/");
            let mut full = root_dir.clone();
            for seg in &clean_segments {
                full.push(seg);
            }
            Ok((normalized, full))
        }
    }
}

/// 按指定根解析可选目标目录（空字符串表示根目录；单文件根拒绝目录操作）
pub fn resolve_doc_dir_path_in_root(
    root: &ResolvedDocRoot,
    rel_dir: &str,
) -> Result<(String, PathBuf), String> {
    match root {
        ResolvedDocRoot::Workspace { data_dir, .. } => resolve_doc_dir_path(data_dir, rel_dir),
        ResolvedDocRoot::ExternalFile { .. } => {
            Err("单文件模式下不支持创建文件夹或导入目录".to_string())
        }
        ResolvedDocRoot::ExternalFolder { root_dir, .. } => {
            let trimmed = rel_dir.trim().replace('\\', "/");
            let stripped = trimmed.trim_matches('/');
            if stripped.is_empty() {
                return Ok((String::new(), root_dir.clone()));
            }
            resolve_doc_path_in_root(root, stripped)
        }
    }
}

/// 外部目录递归扫描后的可见性状态（用于区分纯代码目录与用户新建的空文件夹）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ExternalDirState {
    /// 目录或子树内含至少一篇支持文档（`.md` / `.markdown` / `.pdf`）
    HasSupportedDoc,
    /// 目录内不含非支持文件或被剪枝子目录（含纯空目录及嵌套空目录）
    TrulyEmpty,
    /// 仅包含不支持文件、符号链接、跳过目录或被剪枝的纯代码子目录
    UnsupportedOnly,
}

/// 递归扫描外部文件夹：保留含支持文档（`.md` / `.markdown` / `.pdf`）的目录与纯空目录，自底向上剪枝纯代码或仅含非支持文件的目录
/// 为降低大仓库扫盘开销，目录节点免读 `metadata()`、沿递归透传相对路径，并受总目录访问数上限保护
fn walk_external_docs_dir(
    current: &Path,
    parent_rel: &str,
    out: &mut Vec<DocEntry>,
    visited_dirs: &mut usize,
    truncated: &mut bool,
) -> Result<ExternalDirState, String> {
    if out.len() >= MAX_EXTERNAL_TREE_ENTRIES || *visited_dirs >= MAX_EXTERNAL_SCAN_DIRS {
        *truncated = true;
        return Ok(ExternalDirState::UnsupportedOnly);
    }
    *visited_dirs += 1;
    let read_dir = match fs::read_dir(current) {
        Ok(rd) => rd,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(ExternalDirState::UnsupportedOnly)
        }
        Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
            return Ok(ExternalDirState::UnsupportedOnly)
        }
        Err(e) => return Err(format!("读取外部目录失败 {}: {e}", current.display())),
    };

    let mut subdirs: Vec<(String, PathBuf)> = Vec::new();
    let mut doc_files: Vec<(String, u64, u64)> = Vec::new();
    let mut sibling_assets_stems: HashSet<String> = HashSet::new();
    let mut saw_unsupported = false;

    for entry_res in read_dir {
        let Ok(entry) = entry_res else {
            continue;
        };
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        // 跳过符号链接防止循环目录与越界遍历，并记为非空不支持项
        if ft.is_symlink() {
            saw_unsupported = true;
            continue;
        }
        let file_name_os = entry.file_name();
        let Some(name) = file_name_os.to_str() else {
            saw_unsupported = true;
            continue;
        };
        // 忽略隐藏文件（如 `.DS_Store`）与临时文件，不因系统隐藏项误将新建空文件夹判为非空
        if name.starts_with('.') || name.ends_with(".tmp") || name.ends_with(".bak") {
            continue;
        }
        if ft.is_dir() {
            let lower = name.to_lowercase();
            if let Some(stem) = lower.strip_suffix(".assets") {
                sibling_assets_stems.insert(stem.to_string());
                saw_unsupported = true;
                continue;
            }
            if is_skipped_import_dir(name) {
                saw_unsupported = true;
                continue;
            }
            // 目录不触发 `metadata()` 磁盘探测，避免纯代码子目录白耗系统调用
            subdirs.push((name.to_string(), entry.path()));
        } else {
            if !is_external_markdown_name(name) && !is_pdf_path(name) {
                saw_unsupported = true;
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let updated_at = meta.modified().map(system_time_ms).unwrap_or(0);
            doc_files.push((name.to_string(), updated_at, meta.len()));
        }
    }

    let mut has_supported_doc = false;
    let mut has_kept_empty_dir = false;
    let mut has_pruned_subdir = false;

    for (name, updated_at, size) in doc_files {
        if out.len() >= MAX_EXTERNAL_TREE_ENTRIES {
            *truncated = true;
            break;
        }
        let rel_path = if parent_rel.is_empty() {
            name.clone()
        } else {
            format!("{parent_rel}/{name}")
        };
        let has_assets = if is_external_markdown_name(&name) {
            let stem_lower = doc_stem_for_assets(&name).to_lowercase();
            Some(sibling_assets_stems.contains(&stem_lower))
        } else {
            None
        };
        out.push(DocEntry {
            rel_path,
            name,
            is_dir: false,
            updated_at,
            size,
            has_assets,
        });
        has_supported_doc = true;
    }

    for (name, path) in subdirs {
        if out.len() >= MAX_EXTERNAL_TREE_ENTRIES || *visited_dirs >= MAX_EXTERNAL_SCAN_DIRS {
            *truncated = true;
            break;
        }
        let rel_path = if parent_rel.is_empty() {
            name.clone()
        } else {
            format!("{parent_rel}/{name}")
        };
        let start_idx = out.len();
        out.push(DocEntry {
            rel_path: rel_path.clone(),
            name,
            is_dir: true,
            updated_at: 0,
            size: 0,
            has_assets: None,
        });
        match walk_external_docs_dir(&path, &rel_path, out, visited_dirs, truncated)? {
            ExternalDirState::HasSupportedDoc => {
                has_supported_doc = true;
            }
            ExternalDirState::TrulyEmpty => {
                has_kept_empty_dir = true;
            }
            ExternalDirState::UnsupportedOnly => {
                // 自底向上剪枝纯代码或仅含非支持文件的目录
                out.truncate(start_idx);
                has_pruned_subdir = true;
            }
        }
    }

    if has_supported_doc {
        Ok(ExternalDirState::HasSupportedDoc)
    } else if has_kept_empty_dir || (!saw_unsupported && !has_pruned_subdir) {
        Ok(ExternalDirState::TrulyEmpty)
    } else {
        Ok(ExternalDirState::UnsupportedOnly)
    }
}

/// 按指定根列出目录树（工作区与外部文件夹均保留纯空目录；外部文件夹自底向上剪枝纯代码目录并返回是否触发条目上限截断）
pub fn list_docs_tree_in_root(root: &ResolvedDocRoot) -> Result<(Vec<DocEntry>, bool), String> {
    match root {
        ResolvedDocRoot::Workspace { data_dir, .. } => {
            list_docs_tree(data_dir).map(|entries| (entries, false))
        }
        ResolvedDocRoot::ExternalFile {
            parent_dir,
            file_name,
            file_path,
            ..
        } => {
            let meta = fs::metadata(file_path)
                .map_err(|e| format!("读取文档 {file_name} 元信息失败: {e}"))?;
            let assets_dir = parent_dir.join(format!("{}.assets", doc_stem_for_assets(file_name)));
            let entry = DocEntry {
                rel_path: file_name.clone(),
                name: file_name.clone(),
                is_dir: false,
                updated_at: meta.modified().map(system_time_ms).unwrap_or(0),
                size: meta.len(),
                has_assets: Some(assets_dir.is_dir()),
            };
            Ok((vec![entry], false))
        }
        ResolvedDocRoot::ExternalFolder { root_dir, .. } => {
            let mut entries = Vec::new();
            let mut visited_dirs = 0usize;
            let mut truncated = false;
            walk_external_docs_dir(root_dir, "", &mut entries, &mut visited_dirs, &mut truncated)?;
            entries.sort_by_cached_key(|e| (!e.is_dir, e.rel_path.to_lowercase()));
            Ok((entries, truncated))
        }
    }
}

/// 探测原文件字节流中的 UTF-8 BOM 与 CRLF 行尾习惯（供外部根无损保真写回）
fn detect_text_bom_and_crlf(raw: &[u8]) -> Result<(bool, bool), String> {
    let has_bom = raw.starts_with(&[0xEF, 0xBB, 0xBF]);
    let body = if has_bom { &raw[3..] } else { raw };
    let text = std::str::from_utf8(body).map_err(|_| {
        "暂不支持该文件编码（仅支持 UTF-8 文本），为避免损坏原文件已拒绝操作".to_string()
    })?;
    let mut crlf_count = 0usize;
    let mut lf_only_count = 0usize;
    let bytes = text.as_bytes();
    for (idx, &b) in bytes.iter().enumerate() {
        if b == b'\n' {
            if idx > 0 && bytes[idx - 1] == b'\r' {
                crlf_count += 1;
            } else {
                lf_only_count += 1;
            }
        }
    }
    let has_crlf = crlf_count > 0 && crlf_count >= lf_only_count;
    Ok((has_bom, has_crlf))
}

/// 按指定 BOM 与换行风格编码文本字节流
fn encode_text_with_format(content: &str, has_bom: bool, has_crlf: bool) -> Vec<u8> {
    let normalized = content.replace("\r\n", "\n");
    let final_str = if has_crlf {
        normalized.replace('\n', "\r\n")
    } else {
        normalized
    };
    let mut out = Vec::with_capacity(final_str.len() + if has_bom { 3 } else { 0 });
    if has_bom {
        out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
    }
    out.extend_from_slice(final_str.as_bytes());
    out
}

/// 按指定根读取 Markdown 文档（外部根拒绝非 UTF-8 编码，剥离前端展示用 BOM 与 CRLF）
pub fn read_doc_file_in_root(
    root: &ResolvedDocRoot,
    rel_path: &str,
) -> Result<DocFileContent, String> {
    if !root.is_external() {
        if let ResolvedDocRoot::Workspace { data_dir, .. } = root {
            return read_doc_file(data_dir, rel_path);
        }
    }
    let (norm, full) = resolve_doc_path_in_root(root, rel_path)?;
    if !is_external_markdown_name(&norm) {
        return Err("仅支持读取 .md 或 .markdown 格式文档".to_string());
    }
    let raw = fs::read(&full).map_err(|e| format!("读取文档 {norm} 失败: {e}"))?;
    let (has_bom, _) = detect_text_bom_and_crlf(&raw)?;
    let body = if has_bom { &raw[3..] } else { &raw[..] };
    let text = std::str::from_utf8(body).map_err(|_| {
        "暂不支持该文件编码（仅支持 UTF-8 文本），为避免损坏原文件已拒绝读取".to_string()
    })?;
    let updated_at = file_updated_ms(&full);
    Ok(DocFileContent {
        rel_path: norm,
        content: text.replace("\r\n", "\n"),
        updated_at,
    })
}

/// 按指定根读取 PDF 二进制流
pub fn read_doc_pdf_bytes_in_root(
    root: &ResolvedDocRoot,
    rel_path: &str,
) -> Result<Vec<u8>, String> {
    if let ResolvedDocRoot::Workspace { data_dir, .. } = root {
        return read_doc_pdf_bytes(data_dir, rel_path);
    }
    let (norm, full) = resolve_doc_path_in_root(root, rel_path)?;
    ensure_pdf_extension(&norm)?;
    fs::read(&full).map_err(|e| format!("读取 PDF 文件 {norm} 失败: {e}"))
}

/// 按指定根写入 Markdown 文档（工作区不变；外部根保留原文件 CRLF 与 UTF-8 BOM）
pub fn write_doc_file_in_root(
    root: &ResolvedDocRoot,
    rel_path: &str,
    content: &str,
    tracker: &SelfWriteTracker,
) -> Result<DocFileContent, String> {
    if let ResolvedDocRoot::Workspace { data_dir, .. } = root {
        return write_doc_file(data_dir, rel_path, content, tracker);
    }
    let (norm, full) = resolve_doc_path_in_root(root, rel_path)?;
    if !is_external_markdown_name(&norm) {
        return Err("仅支持写入 .md 或 .markdown 格式文档".to_string());
    }
    let (has_bom, has_crlf) = if full.is_file() {
        let existing = fs::read(&full).map_err(|e| format!("读取原文档格式失败: {e}"))?;
        detect_text_bom_and_crlf(&existing)?
    } else {
        (false, false)
    };
    let encoded = encode_text_with_format(content, has_bom, has_crlf);
    tracker.record(&full);
    atomic_write_bytes(&full, &encoded)?;
    tracker.record(&full);
    let updated_at = file_updated_ms(&full);
    Ok(DocFileContent {
        rel_path: norm,
        content: content.replace("\r\n", "\n"),
        updated_at,
    })
}

/// 按指定根创建文件夹（单文件根明确拒绝）
pub fn create_doc_folder_in_root(
    root: &ResolvedDocRoot,
    rel_path: &str,
    tracker: &SelfWriteTracker,
) -> Result<DocEntry, String> {
    match root {
        ResolvedDocRoot::Workspace { data_dir, .. } => create_doc_folder(data_dir, rel_path, tracker),
        ResolvedDocRoot::ExternalFile { .. } => {
            Err("单文件模式下不支持新建文件夹".to_string())
        }
        ResolvedDocRoot::ExternalFolder { .. } => {
            let (norm, full) = resolve_doc_path_in_root(root, rel_path)?;
            if full.exists() && !full.is_dir() {
                return Err(format!("同名文件已存在：{norm}"));
            }
            tracker.record(&full);
            fs::create_dir_all(&full).map_err(|e| format!("创建文件夹失败 {norm}: {e}"))?;
            let name = full
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or(&norm)
                .to_string();
            Ok(DocEntry {
                rel_path: norm,
                name,
                is_dir: true,
                updated_at: file_updated_ms(&full),
                size: 0,
                has_assets: None,
            })
        }
    }
}

/// 改写单篇外部文档中指向 `<旧名>.assets/` 的图片相对引用为 `<新名>.assets/`（严格跳过代码块与行内代码）
fn rewrite_assets_folder_refs_in_content(
    content: &str,
    old_assets_name: &str,
    new_assets_name: &str,
) -> Option<String> {
    if old_assets_name == new_assets_name {
        return None;
    }
    let old_lower = old_assets_name.to_lowercase();
    let rewrite_target = |raw_target: &str| -> Option<String> {
        let decoded = percent_decode_utf8(raw_target.trim()).replace('\\', "/");
        let (dot_prefix, rest) = if let Some(r) = decoded.strip_prefix("./") {
            ("./", r)
        } else {
            ("", decoded.as_str())
        };
        let (first_seg, tail) = rest.split_once('/')?;
        let matches_old = if cfg!(any(target_os = "macos", target_os = "windows")) {
            first_seg.to_lowercase() == old_lower
        } else {
            first_seg == old_assets_name
        };
        if !matches_old {
            return None;
        }
        // 若原写法含 `%20` 等百分号编码且未包尖括号，继续对新目录名中的空格与括号做最小编码
        let use_percent = raw_target.contains('%') && !raw_target.trim().starts_with('<');
        let next_folder = if use_percent {
            encode_md_link_segment(new_assets_name)
        } else {
            new_assets_name.to_string()
        };
        let next_tail = if use_percent {
            tail.split('/')
                .map(encode_md_link_segment)
                .collect::<Vec<_>>()
                .join("/")
        } else {
            tail.to_string()
        };
        Some(format!("{dot_prefix}{next_folder}/{next_tail}"))
    };

    let mut changed = false;
    let mut out_lines: Vec<String> = Vec::new();
    let mut in_fence: Option<(char, usize)> = None;

    for line in content.split('\n') {
        let trimmed = line.trim_start();
        if let Some((f_char, f_len)) = in_fence {
            out_lines.push(line.to_string());
            let marker_len = trimmed.chars().take_while(|c| *c == f_char).count();
            if marker_len >= f_len && trimmed[marker_len..].trim().is_empty() {
                in_fence = None;
            }
            continue;
        }
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            let f_char = trimmed.chars().next().unwrap_or('`');
            let f_len = trimmed.chars().take_while(|c| *c == f_char).count();
            let info_rest = &trimmed[f_len..];
            if f_len >= 3 && !(f_char == '`' && info_rest.contains('`')) {
                in_fence = Some((f_char, f_len));
                out_lines.push(line.to_string());
                continue;
            }
        }

        let bytes = line.as_bytes();
        let mut cursor = 0usize;
        let mut rebuilt = String::with_capacity(line.len());

        while cursor < bytes.len() {
            // 跳过行内代码
            if bytes[cursor] == b'`' {
                let mut tick_count = 0usize;
                while cursor + tick_count < bytes.len() && bytes[cursor + tick_count] == b'`' {
                    tick_count += 1;
                }
                let mut search = cursor + tick_count;
                let mut found_end: Option<usize> = None;
                while search < bytes.len() {
                    if bytes[search] == b'`' {
                        let mut close_ticks = 0usize;
                        while search + close_ticks < bytes.len()
                            && bytes[search + close_ticks] == b'`'
                        {
                            close_ticks += 1;
                        }
                        if close_ticks == tick_count {
                            found_end = Some(search + close_ticks);
                            break;
                        }
                        search += close_ticks;
                        continue;
                    }
                    search += 1;
                }
                let next_pos = found_end.unwrap_or(cursor + tick_count);
                rebuilt.push_str(&line[cursor..next_pos]);
                cursor = next_pos;
                continue;
            }

            // 匹配 Markdown 图片语法 `![...](...)`
            if bytes[cursor] == b']' && cursor + 1 < bytes.len() && bytes[cursor + 1] == b'(' {
                let prefix_slice = &line[..cursor];
                let is_img = prefix_slice
                    .rfind('[')
                    .map(|open_idx| open_idx > 0 && bytes[open_idx - 1] == b'!')
                    .unwrap_or(false);
                if is_img {
                    if let Some(close_rel) = find_md_link_close_paren(&line[cursor + 2..]) {
                        let raw_inside = &line[cursor + 2..cursor + 2 + close_rel];
                        let trimmed_inside = raw_inside.trim();
                        let was_angle = trimmed_inside.starts_with('<');
                        let (inner_unwrapped, opt_title) =
                            split_md_link_target_and_title(trimmed_inside);
                        if let Some(next_target) = rewrite_target(inner_unwrapped) {
                            let formatted_target =
                                if was_angle || (next_target.contains(' ') && !next_target.contains('%')) {
                                    format!("<{next_target}>")
                                } else {
                                    next_target
                                };
                            let formatted = match opt_title {
                                Some(t) => format!("{formatted_target} {t}"),
                                None => formatted_target,
                            };
                            changed = true;
                            rebuilt.push_str("](");
                            rebuilt.push_str(&formatted);
                            rebuilt.push(')');
                            cursor += 2 + close_rel + 1;
                            continue;
                        }
                    }
                }
            }

            // 匹配 HTML `<img ... src="...">` 属性
            if line[cursor..].len() >= 6 {
                let slice_lower_head = &line[cursor..];
                if (slice_lower_head.starts_with("src=\"")
                    || slice_lower_head.starts_with("SRC=\"")
                    || slice_lower_head.starts_with("src='")
                    || slice_lower_head.starts_with("SRC='"))
                    && (cursor == 0 || bytes[cursor - 1].is_ascii_whitespace())
                {
                    let quote = bytes[cursor + 4];
                    if let Some(end_rel) = line[cursor + 5..].find(quote as char) {
                        let attr_val = &line[cursor + 5..cursor + 5 + end_rel];
                        if let Some(next_val) = rewrite_target(attr_val) {
                            changed = true;
                            rebuilt.push_str(&line[cursor..cursor + 5]);
                            rebuilt.push_str(&next_val);
                            rebuilt.push(quote as char);
                            cursor += 5 + end_rel + 1;
                            continue;
                        }
                    }
                }
            }

            let ch = line[cursor..].chars().next().unwrap();
            rebuilt.push(ch);
            cursor += ch.len_utf8();
        }
        out_lines.push(rebuilt);
    }

    if !changed {
        return None;
    }
    Some(out_lines.join("\n"))
}

/// 执行带大小写仅改名两步临时交换的原子重命名
fn rename_path_case_safe(old_full: &Path, new_full: &Path, case_only: bool) -> Result<(), String> {
    if case_only {
        let seq = RENAME_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let tmp = old_full.with_extension(format!(
            "anchor_rename_{}_{}.tmp",
            std::process::id(),
            seq
        ));
        fs::rename(old_full, &tmp).map_err(|e| format!("重命名失败: {e}"))?;
        if let Err(e) = fs::rename(&tmp, new_full) {
            let _ = fs::rename(&tmp, old_full);
            return Err(format!("重命名失败: {e}"));
        }
        return Ok(());
    }
    fs::rename(old_full, new_full).map_err(|e| format!("移动/重命名失败: {e}"))
}

/// 按指定根重命名或移动文档/文件夹（工作区保持自动修入链；外部根按 Typora 规则可选连带移动 `.assets/` 且不改入链）
pub fn rename_doc_entry_in_root(
    root: &ResolvedDocRoot,
    old_rel_path: &str,
    new_rel_path: &str,
    move_assets: bool,
    tracker: &SelfWriteTracker,
) -> Result<RenameDocResult, String> {
    if let ResolvedDocRoot::Workspace { data_dir, .. } = root {
        let (new_rel, rewritten) =
            rename_doc_entry_with_rewrites(data_dir, old_rel_path, new_rel_path, tracker)?;
        return Ok(RenameDocResult {
            new_rel_path: new_rel,
            rewritten_paths: rewritten,
            assets_moved: false,
        });
    }

    let (old_norm, old_full) = resolve_doc_path_in_root(root, old_rel_path)?;
    let (new_norm, new_full) = match root {
        ResolvedDocRoot::ExternalFile { parent_dir, .. } => {
            let trimmed = new_rel_path.trim().replace('\\', "/");
            let stripped = trimmed.trim_matches('/');
            if stripped.is_empty() || stripped.contains('/') || is_forbidden_external_segment(stripped)
            {
                return Err("单文件模式下仅支持在原目录内重命名".to_string());
            }
            (stripped.to_string(), parent_dir.join(stripped))
        }
        ResolvedDocRoot::ExternalFolder { .. } => resolve_doc_path_in_root(root, new_rel_path)?,
        ResolvedDocRoot::Workspace { .. } => unreachable!(),
    };

    if !old_full.exists() {
        return Err(format!("源文件或文件夹不存在：{old_norm}"));
    }
    if old_norm == new_norm {
        return Ok(RenameDocResult {
            new_rel_path: new_norm,
            rewritten_paths: Vec::new(),
            assets_moved: false,
        });
    }

    let is_dir = old_full.is_dir();
    if !is_dir {
        if is_pdf_path(&old_norm) {
            ensure_pdf_extension(&new_norm)?;
        } else if !is_external_markdown_name(&new_norm) {
            return Err("文档仅支持 .md 或 .markdown 扩展名".to_string());
        }
    }

    let old_lower = old_norm.to_lowercase();
    let new_lower = new_norm.to_lowercase();
    if is_dir
        && (new_norm == old_norm
            || new_norm.starts_with(&format!("{old_norm}/"))
            || new_lower.starts_with(&format!("{old_lower}/")))
    {
        return Err("不能将文件夹移动到自身子目录内".to_string());
    }

    let case_only_rename = old_lower == new_lower;
    if new_full.exists() && !case_only_rename {
        return Err(format!("目标已存在：{new_norm}"));
    }

    // 预检同名 `<文档名>.assets/` 冲突，防止移动一半产生脏状态
    let assets_plan: Option<(PathBuf, PathBuf, String, String, bool)> =
        if !is_dir && move_assets && is_external_markdown_name(&old_norm) {
            let old_name = old_full.file_name().and_then(|n| n.to_str()).unwrap_or("");
            let new_name = new_full.file_name().and_then(|n| n.to_str()).unwrap_or("");
            let old_assets_name = format!("{}.assets", doc_stem_for_assets(old_name));
            let new_assets_name = format!("{}.assets", doc_stem_for_assets(new_name));
            let old_assets_dir = old_full
                .parent()
                .map(|p| p.join(&old_assets_name))
                .unwrap_or_default();
            let new_assets_dir = new_full
                .parent()
                .map(|p| p.join(&new_assets_name))
                .unwrap_or_default();
            if old_assets_dir.is_dir() && old_assets_dir != new_assets_dir {
                let assets_case_only = normalize_path_for_compare(&old_assets_dir)
                    == normalize_path_for_compare(&new_assets_dir);
                if new_assets_dir.exists() && !assets_case_only {
                    return Err(format!(
                        "目标位置已存在同名图片文件夹「{new_assets_name}」，已取消操作以避免覆盖"
                    ));
                }
                Some((
                    old_assets_dir,
                    new_assets_dir,
                    old_assets_name,
                    new_assets_name,
                    assets_case_only,
                ))
            } else {
                None
            }
        } else {
            None
        };

    if let Some(parent) = new_full.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目标目录失败: {e}"))?;
    }

    tracker.record(&old_full);
    tracker.record(&new_full);
    rename_path_case_safe(&old_full, &new_full, case_only_rename)?;

    let mut assets_moved = false;
    let mut rewritten_paths: Vec<String> = Vec::new();

    if let Some((old_assets_dir, new_assets_dir, old_assets_name, new_assets_name, assets_case_only)) =
        assets_plan
    {
        tracker.record(&old_assets_dir);
        tracker.record(&new_assets_dir);
        if let Err(err) = rename_path_case_safe(&old_assets_dir, &new_assets_dir, assets_case_only) {
            // 移动图片文件夹失败时回滚文档重命名，保证原子一致
            let _ = rename_path_case_safe(&new_full, &old_full, case_only_rename);
            return Err(format!("移动图片文件夹失败，已还原文档：{err}"));
        }
        assets_moved = true;

        if old_assets_name != new_assets_name {
            if let Ok(raw) = fs::read(&new_full) {
                if let Ok((has_bom, has_crlf)) = detect_text_bom_and_crlf(&raw) {
                    let body = if has_bom { &raw[3..] } else { &raw[..] };
                    if let Ok(text) = std::str::from_utf8(body) {
                        let normalized = text.replace("\r\n", "\n");
                        if let Some(rewritten) = rewrite_assets_folder_refs_in_content(
                            &normalized,
                            &old_assets_name,
                            &new_assets_name,
                        ) {
                            let encoded = encode_text_with_format(&rewritten, has_bom, has_crlf);
                            tracker.record(&new_full);
                            if atomic_write_bytes(&new_full, &encoded).is_ok() {
                                rewritten_paths.push(new_norm.clone());
                            }
                            tracker.record(&new_full);
                        }
                    }
                }
            }
        }
    }

    Ok(RenameDocResult {
        new_rel_path: new_norm,
        rewritten_paths,
        assets_moved,
    })
}

/// 按指定根导入单篇外部 Markdown / PDF 文件（外部文件夹根保留 `.markdown` 原后缀，单文件根拒绝）
pub fn import_md_file_in_root(
    root: &ResolvedDocRoot,
    source: &Path,
    target_dir_rel: &str,
    tracker: &SelfWriteTracker,
) -> Result<DocEntry, String> {
    if let ResolvedDocRoot::Workspace { data_dir, .. } = root {
        return import_md_file_into_dir(data_dir, source, target_dir_rel, tracker);
    }
    if matches!(root, ResolvedDocRoot::ExternalFile { .. }) {
        return Err("单文件模式下不支持拖入或导入其他文档".to_string());
    }
    if !source.exists() || !source.is_file() {
        return Err(format!("源文件不存在：{}", source.display()));
    }
    let raw_name = source
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "无法识别导入文件名".to_string())?;
    let raw_lower = raw_name.to_lowercase();
    let (stem, target_ext) = if raw_lower.ends_with(".pdf") {
        (&raw_name[..raw_name.len() - 4], "pdf")
    } else if raw_lower.ends_with(".markdown") {
        (&raw_name[..raw_name.len() - 9], "markdown")
    } else if raw_lower.ends_with(".md") {
        (&raw_name[..raw_name.len() - 3], "md")
    } else {
        (raw_name, "md")
    };
    let base_stem = sanitize_segment_name(stem, "imported-doc");
    let (dir_norm, dir_full) = resolve_doc_dir_path_in_root(root, target_dir_rel)?;
    fs::create_dir_all(&dir_full).map_err(|e| format!("创建目标目录失败: {e}"))?;

    let mut candidate_name = format!("{base_stem}.{target_ext}");
    let mut counter = 1usize;
    while dir_full.join(&candidate_name).exists() {
        candidate_name = format!("{base_stem}-{counter}.{target_ext}");
        counter += 1;
    }
    let rel_path = if dir_norm.is_empty() {
        candidate_name.clone()
    } else {
        format!("{dir_norm}/{candidate_name}")
    };

    if target_ext == "pdf" {
        let dest_full = dir_full.join(&candidate_name);
        tracker.record(&dest_full);
        fs::copy(source, &dest_full)
            .map_err(|e| format!("导入 PDF 文件 {} 失败: {e}", source.display()))?;
        tracker.record(&dest_full);
        return Ok(DocEntry {
            rel_path,
            name: candidate_name,
            is_dir: false,
            updated_at: file_updated_ms(&dest_full),
            size: fs::metadata(&dest_full).map(|m| m.len()).unwrap_or(0),
            has_assets: None,
        });
    }

    let raw = fs::read(source)
        .map_err(|e| format!("读取导入文件 {} 失败: {e}", source.display()))?;
    let (has_bom, has_crlf) = detect_text_bom_and_crlf(&raw)?;
    let body = if has_bom { &raw[3..] } else { &raw[..] };
    let text = std::str::from_utf8(body).map_err(|_| "导入文件不是有效的 UTF-8 文本".to_string())?;
    let encoded = encode_text_with_format(text, has_bom, has_crlf);
    let dest_full = dir_full.join(&candidate_name);
    tracker.record(&dest_full);
    atomic_write_bytes(&dest_full, &encoded)?;
    tracker.record(&dest_full);
    Ok(DocEntry {
        rel_path,
        name: candidate_name,
        is_dir: false,
        updated_at: file_updated_ms(&dest_full),
        size: encoded.len() as u64,
        has_assets: Some(false),
    })
}

/// 按指定根递归复制导入外部文件夹
pub fn import_md_folder_in_root(
    root: &ResolvedDocRoot,
    source_dir: &Path,
    target_dir_rel: &str,
    tracker: &SelfWriteTracker,
) -> Result<FolderImportResult, String> {
    if let ResolvedDocRoot::Workspace { data_dir, .. } = root {
        return import_md_folder_into_dir(data_dir, source_dir, target_dir_rel, tracker);
    }
    if matches!(root, ResolvedDocRoot::ExternalFile { .. }) {
        return Err("单文件模式下不支持导入文件夹".to_string());
    }
    if !source_dir.exists() || !source_dir.is_dir() {
        return Err(format!("源文件夹不存在：{}", source_dir.display()));
    }
    if paths_overlap(source_dir, root.base_dir()) {
        return Err("不能将目标文件夹本身或其父/子目录直接复制导入自身".to_string());
    }

    let mut md_files: Vec<(Vec<String>, PathBuf)> = Vec::new();
    let mut rel_dirs: Vec<String> = Vec::new();
    let mut skipped_count = 0usize;
    collect_md_files_recursive(
        source_dir,
        source_dir,
        &mut rel_dirs,
        &mut md_files,
        &mut skipped_count,
    );
    if md_files.is_empty() {
        return Ok(FolderImportResult {
            root_folder_rel_path: String::new(),
            imported_docs: Vec::new(),
            skipped_count,
        });
    }

    let raw_folder_name = source_dir
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("imported-folder");
    let base_folder = sanitize_segment_name(raw_folder_name, "imported-folder");
    let (parent_norm, parent_full) = resolve_doc_dir_path_in_root(root, target_dir_rel)?;
    fs::create_dir_all(&parent_full).map_err(|e| format!("创建目标目录失败: {e}"))?;

    let mut folder_name = base_folder.clone();
    let mut counter = 1usize;
    while parent_full.join(&folder_name).exists() {
        folder_name = format!("{base_folder}-{counter}");
        counter += 1;
    }
    let root_folder_rel = if parent_norm.is_empty() {
        folder_name.clone()
    } else {
        format!("{parent_norm}/{folder_name}")
    };
    create_doc_folder_in_root(root, &root_folder_rel, tracker)?;

    let mut imported_docs = Vec::new();
    for (sub_dirs, file_path) in md_files {
        let dest_dir_rel = if sub_dirs.is_empty() {
            root_folder_rel.clone()
        } else {
            format!("{root_folder_rel}/{}", sub_dirs.join("/"))
        };
        match import_md_file_in_root(root, &file_path, &dest_dir_rel, tracker) {
            Ok(entry) => imported_docs.push(entry),
            Err(_) => skipped_count += 1,
        }
    }
    Ok(FolderImportResult {
        root_folder_rel_path: root_folder_rel,
        imported_docs,
        skipped_count,
    })
}

/// 按指定根批量导入混合外部路径（文件与文件夹）
pub fn import_doc_paths_in_root(
    root: &ResolvedDocRoot,
    sources: &[PathBuf],
    target_dir_rel: &str,
    tracker: &SelfWriteTracker,
) -> Result<PathsImportResult, String> {
    if let ResolvedDocRoot::Workspace { data_dir, .. } = root {
        return import_doc_paths_into_dir(data_dir, sources, target_dir_rel, tracker);
    }
    if matches!(root, ResolvedDocRoot::ExternalFile { .. }) {
        return Err("单文件模式下不支持拖入导入".to_string());
    }
    let mut imported_docs = Vec::new();
    let mut imported_folders = Vec::new();
    let mut skipped_count = 0usize;
    for src in sources {
        if !src.exists() {
            skipped_count += 1;
            continue;
        }
        if src.is_dir() {
            let res = import_md_folder_in_root(root, src, target_dir_rel, tracker)?;
            skipped_count += res.skipped_count;
            if !res.root_folder_rel_path.is_empty() {
                imported_folders.push(res.root_folder_rel_path);
            }
            imported_docs.extend(res.imported_docs);
        } else if src.is_file() {
            let is_supported = src
                .file_name()
                .and_then(|n| n.to_str())
                .map(|n| is_external_markdown_name(n) || is_pdf_path(n))
                .unwrap_or(false);
            if !is_supported {
                skipped_count += 1;
                continue;
            }
            match import_md_file_in_root(root, src, target_dir_rel, tracker) {
                Ok(entry) => imported_docs.push(entry),
                Err(_) => skipped_count += 1,
            }
        } else {
            skipped_count += 1;
        }
    }
    Ok(PathsImportResult {
        imported_docs,
        imported_folders,
        skipped_count,
    })
}

/// 按指定根检索文档增量内存索引（工作区与外部根按各自根路径独立分桶）
pub fn search_docs_in_root(
    root: &ResolvedDocRoot,
    raw_query: &str,
    limit: usize,
) -> Result<Vec<DocSearchHit>, String> {
    if let ResolvedDocRoot::Workspace { data_dir, .. } = root {
        return search_docs(data_dir, raw_query, limit);
    }
    let q = raw_query.trim().to_lowercase();
    if q.is_empty() || limit == 0 {
        return Ok(Vec::new());
    }
    let (all_entries, _) = list_docs_tree_in_root(root)?;
    let entries: Vec<DocEntry> = all_entries.into_iter().filter(|e| !e.is_dir).collect();
    if entries.is_empty() {
        return Ok(Vec::new());
    }

    let base_dir = root.base_dir();
    let index_path_raw = match root {
        ResolvedDocRoot::ExternalFile { file_path, .. } => file_path.as_path(),
        _ => base_dir,
    };
    let workspace_key = fs::canonicalize(index_path_raw).unwrap_or_else(|_| index_path_raw.to_path_buf());
    let live_paths: HashSet<String> = entries.iter().map(|e| e.rel_path.clone()).collect();

    let stale_entries: Vec<DocEntry> = {
        let mut all_ws = docs_search_index()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if !all_ws.contains_key(&workspace_key) && all_ws.len() >= MAX_INDEXED_WORKSPACES {
            all_ws.clear();
        }
        let ws_map = all_ws.entry(workspace_key.clone()).or_default();
        ws_map.retain(|rel, _| live_paths.contains(rel));
        entries
            .iter()
            .filter(|entry| match ws_map.get(&entry.rel_path) {
                Some(cached) => {
                    cached.modified_ms != entry.updated_at || cached.byte_len != entry.size
                }
                None => true,
            })
            .cloned()
            .collect()
    };

    if !stale_entries.is_empty() {
        let mut refreshed: Vec<(String, CachedDocIndexEntry)> = Vec::with_capacity(stale_entries.len());
        for entry in stale_entries {
            let full = base_dir.join(entry.rel_path.replace('/', std::path::MAIN_SEPARATOR_STR));
            let content = if is_external_markdown_name(&entry.rel_path)
                && entry.size <= MAX_INDEXED_DOC_BYTES
            {
                fs::read_to_string(&full).unwrap_or_default()
            } else {
                String::new()
            };
            refreshed.push((
                entry.rel_path.clone(),
                CachedDocIndexEntry {
                    modified_ms: entry.updated_at,
                    byte_len: entry.size,
                    name_lower: entry.name.to_lowercase(),
                    stem_lower: lowercase_doc_stem(&entry.name),
                    path_lower: entry.rel_path.to_lowercase(),
                    content_lower: content.to_lowercase(),
                    content,
                },
            ));
        }
        let mut all_ws = docs_search_index()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if !all_ws.contains_key(&workspace_key) && all_ws.len() >= MAX_INDEXED_WORKSPACES {
            all_ws.clear();
        }
        let ws_map = all_ws.entry(workspace_key.clone()).or_default();
        for (rel, cached) in refreshed {
            if !live_paths.contains(&rel) {
                continue;
            }
            let keep_existing = ws_map
                .get(&rel)
                .map(|cur| cur.modified_ms > cached.modified_ms)
                .unwrap_or(false);
            if !keep_existing {
                ws_map.insert(rel, cached);
            }
        }
    }

    let mut scored: Vec<(u16, u64, DocSearchHit)> = Vec::new();
    {
        let all_ws = docs_search_index()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(ws_map) = all_ws.get(&workspace_key) {
            for entry in &entries {
                let Some(cached) = ws_map.get(&entry.rel_path) else {
                    continue;
                };
                let mut score: u16 = 0;
                if cached.stem_lower == q || cached.name_lower == q {
                    score += 100;
                } else if cached.stem_lower.starts_with(&q) || cached.name_lower.starts_with(&q) {
                    score += 60;
                } else if cached.name_lower.contains(&q) {
                    score += 40;
                }
                if cached.path_lower.contains(&q) {
                    score += 20;
                }
                if !cached.content_lower.is_empty() && cached.content_lower.contains(&q) {
                    let extra_hits = cached
                        .content_lower
                        .matches(&q)
                        .take(16)
                        .count()
                        .saturating_sub(1)
                        .min(15) as u16;
                    score += 10 + extra_hits;
                }
                if score > 0 {
                    let snippet = extract_snippet(&cached.content, &q);
                    scored.push((
                        score,
                        entry.updated_at,
                        DocSearchHit {
                            rel_path: entry.rel_path.clone(),
                            name: entry.name.clone(),
                            snippet,
                            updated_at: entry.updated_at,
                            score,
                        },
                    ));
                }
            }
        }
    }
    scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    Ok(scored.into_iter().take(limit).map(|(_, _, hit)| hit).collect())
}

/// 卸载外部根时清理对应的全文搜索与引用图谱内存索引条目，避免常驻内存泄漏
pub fn purge_search_index_for_path(path: &Path) {
    let key_raw = path.to_path_buf();
    let key_canon = fs::canonicalize(path).unwrap_or_else(|_| key_raw.clone());
    let mut all_ws = docs_search_index()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    all_ws.remove(&key_raw);
    all_ws.remove(&key_canon);
    drop(all_ws);

    let mut all_graph = docs_graph_index()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    all_graph.remove(&key_raw);
    all_graph.remove(&key_canon);
}

/// 生成知识星球节点展示标题（Markdown 剥离扩展名，PDF 保留 `.pdf` 便于直观识别）
fn graph_node_display_title(file_name: &str, is_pdf: bool) -> String {
    if is_pdf {
        return file_name.to_string();
    }
    let lower = file_name.to_lowercase();
    if lower.ends_with(".markdown") && file_name.len() > 9 {
        return file_name[..file_name.len() - 9].to_string();
    }
    if lower.ends_with(".md") && file_name.len() > 3 {
        return file_name[..file_name.len() - 3].to_string();
    }
    file_name.to_string()
}

/// 构造前端统一使用的虚拟路径（工作区直接返回相对路径，外部根附加 `.ext/<rootId>/` 前缀）
fn to_virtual_graph_path(root_id: Option<&str>, rel_path: &str) -> String {
    match root_id {
        Some(rid) => format!(".ext/{rid}/{rel_path}"),
        None => rel_path.to_string(),
    }
}

/// 解析单篇变更 Markdown 文档的出链列表（无共享可变状态，供单线程或多线程并发调用）
fn parse_stale_doc_entry(
    root: &ResolvedDocRoot,
    base_dir: &Path,
    allow_markdown_ext: bool,
    entry: DocEntry,
) -> (String, CachedDocLinks) {
    let can_parse_md = if allow_markdown_ext {
        is_external_markdown_name(&entry.rel_path)
    } else {
        is_md_path(&entry.rel_path)
    };
    let raw_targets = if can_parse_md && entry.size <= MAX_INDEXED_DOC_BYTES {
        let full = match root {
            ResolvedDocRoot::ExternalFile { file_path, .. } => file_path.clone(),
            _ => base_dir.join(entry.rel_path.replace('/', std::path::MAIN_SEPARATOR_STR)),
        };
        match fs::read_to_string(&full) {
            Ok(text) => extract_doc_outbound_targets(
                &entry.rel_path,
                &text.replace("\r\n", "\n").replace('\r', "\n"),
                allow_markdown_ext,
            ),
            Err(_) => Vec::new(),
        }
    } else {
        Vec::new()
    };
    (
        entry.rel_path,
        CachedDocLinks {
            modified_ms: entry.updated_at,
            byte_len: entry.size,
            raw_targets,
        },
    )
}

/// 独立采集单个知识库根的星系元信息、文档节点与同根引用边（大目录冷启动自动启用多线程并行读盘）
fn collect_single_root_graph(
    root: &ResolvedDocRoot,
    galaxy_id: &str,
    galaxy_name: &str,
    galaxy_kind: &str,
) -> Result<Option<(KnowledgeGraphGalaxy, Vec<KnowledgeGraphNode>, Vec<KnowledgeGraphEdge>)>, String>
{
    let (all_entries, _) = list_docs_tree_in_root(root)?;
    let doc_entries: Vec<DocEntry> = all_entries.into_iter().filter(|e| !e.is_dir).collect();
    if doc_entries.is_empty() {
        return Ok(None);
    }

    let allow_markdown_ext = root.is_external();
    let root_id_owned = root.root_id().map(|s| s.to_string());
    let base_dir = root.base_dir();
    let cache_key_raw = match root {
        ResolvedDocRoot::ExternalFile { file_path, .. } => file_path.as_path(),
        _ => base_dir,
    };
    let cache_key = fs::canonicalize(cache_key_raw).unwrap_or_else(|_| cache_key_raw.to_path_buf());
    let live_paths: HashSet<String> = doc_entries.iter().map(|e| e.rel_path.clone()).collect();

    let stale_entries: Vec<DocEntry> = {
        let mut all_graph = docs_graph_index()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if !all_graph.contains_key(&cache_key) && all_graph.len() >= MAX_INDEXED_WORKSPACES {
            all_graph.clear();
        }
        let bucket = all_graph.entry(cache_key.clone()).or_default();
        bucket.retain(|rel, _| live_paths.contains(rel));
        doc_entries
            .iter()
            .filter(|entry| match bucket.get(&entry.rel_path) {
                Some(cached) => {
                    cached.modified_ms != entry.updated_at || cached.byte_len != entry.size
                }
                None => true,
            })
            .cloned()
            .collect()
    };

    if !stale_entries.is_empty() {
        let refreshed: Vec<(String, CachedDocLinks)> = if stale_entries.len() >= 48 {
            let worker_count = std::thread::available_parallelism()
                .map(|n| n.get())
                .unwrap_or(4)
                .clamp(2, 8);
            let chunk_size = stale_entries.len().div_ceil(worker_count);
            std::thread::scope(|scope| {
                let mut handles = Vec::new();
                for chunk in stale_entries.chunks(chunk_size) {
                    handles.push(scope.spawn(move || {
                        chunk
                            .iter()
                            .cloned()
                            .map(|entry| {
                                parse_stale_doc_entry(root, base_dir, allow_markdown_ext, entry)
                            })
                            .collect::<Vec<_>>()
                    }));
                }
                let mut merged = Vec::with_capacity(stale_entries.len());
                for handle in handles {
                    if let Ok(mut part) = handle.join() {
                        merged.append(&mut part);
                    }
                }
                merged
            })
        } else {
            stale_entries
                .into_iter()
                .map(|entry| parse_stale_doc_entry(root, base_dir, allow_markdown_ext, entry))
                .collect()
        };

        let mut all_graph = docs_graph_index()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let bucket = all_graph.entry(cache_key.clone()).or_default();
        for (rel, item) in refreshed {
            bucket.insert(rel, item);
        }
    }

    // 在单个根内部构建大小写不敏感索引，仅链接真实存在的同根文档且严禁跨根串线
    let mut lower_to_canonical: HashMap<String, String> = HashMap::with_capacity(doc_entries.len());
    for entry in &doc_entries {
        lower_to_canonical.insert(entry.rel_path.to_lowercase(), entry.rel_path.clone());
    }

    let mut edge_weights: HashMap<(String, String), usize> = HashMap::new();
    let mut out_neighbors: HashMap<String, HashSet<String>> = HashMap::new();
    let mut in_neighbors: HashMap<String, HashSet<String>> = HashMap::new();

    {
        let all_graph = docs_graph_index()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(bucket) = all_graph.get(&cache_key) {
            for entry in &doc_entries {
                let Some(cached) = bucket.get(&entry.rel_path) else {
                    continue;
                };
                for raw_target in &cached.raw_targets {
                    let Some(canon_target) = lower_to_canonical.get(&raw_target.to_lowercase())
                    else {
                        continue;
                    };
                    if canon_target == &entry.rel_path {
                        continue;
                    }
                    let src_virtual =
                        to_virtual_graph_path(root_id_owned.as_deref(), &entry.rel_path);
                    let dst_virtual =
                        to_virtual_graph_path(root_id_owned.as_deref(), canon_target);
                    *edge_weights
                        .entry((src_virtual.clone(), dst_virtual.clone()))
                        .or_insert(0) += 1;
                    out_neighbors
                        .entry(src_virtual.clone())
                        .or_default()
                        .insert(dst_virtual.clone());
                    in_neighbors
                        .entry(dst_virtual)
                        .or_default()
                        .insert(src_virtual);
                }
            }
        }
    }

    let galaxy = KnowledgeGraphGalaxy {
        id: galaxy_id.to_string(),
        name: galaxy_name.to_string(),
        kind: galaxy_kind.to_string(),
        root_id: root_id_owned.clone(),
        doc_count: doc_entries.len(),
    };

    let mut root_nodes = Vec::with_capacity(doc_entries.len());
    for entry in doc_entries {
        let is_pdf = is_pdf_path(&entry.rel_path);
        let virtual_path = to_virtual_graph_path(root_id_owned.as_deref(), &entry.rel_path);
        let folder = match entry.rel_path.split_once('/') {
            Some((first, _)) => first.to_string(),
            None => String::new(),
        };
        let in_degree = in_neighbors.get(&virtual_path).map(|s| s.len()).unwrap_or(0);
        let out_degree = out_neighbors
            .get(&virtual_path)
            .map(|s| s.len())
            .unwrap_or(0);
        root_nodes.push(KnowledgeGraphNode {
            path: virtual_path,
            root_id: root_id_owned.clone(),
            galaxy_id: galaxy_id.to_string(),
            folder,
            title: graph_node_display_title(&entry.name, is_pdf),
            rel_path: entry.rel_path,
            is_pdf,
            updated_at: entry.updated_at,
            size: entry.size,
            in_degree,
            out_degree,
        });
    }

    let mut root_edges: Vec<KnowledgeGraphEdge> = edge_weights
        .into_iter()
        .map(|((source, target), weight)| KnowledgeGraphEdge {
            source,
            target,
            weight,
        })
        .collect();
    root_edges.sort_by(|a, b| a.source.cmp(&b.source).then_with(|| a.target.cmp(&b.target)));
    Ok(Some((galaxy, root_nodes, root_edges)))
}

/// 汇总自有工作区与全部当前在线的外部挂载根，按多根并发构建同一世界引用图谱（离线根自动跳过）
pub fn build_knowledge_graph(
    data_dir: &Path,
    doc_roots: &[DocRootConfig],
) -> Result<KnowledgeGraphPayload, String> {
    let mut root_jobs: Vec<(ResolvedDocRoot, String, String, String)> = Vec::new();
    root_jobs.push((
        ResolvedDocRoot::Workspace {
            data_dir: data_dir.to_path_buf(),
            docs_root: docs_root(data_dir),
        },
        "workspace".to_string(),
        "workspace".to_string(),
        "workspace".to_string(),
    ));

    for cfg_root in doc_roots {
        let info = build_doc_root_info(cfg_root);
        if !info.available {
            continue;
        }
        let pb = PathBuf::from(&cfg_root.path);
        let resolved = if cfg_root.kind == "file" {
            let Some(parent_dir) = pb.parent().map(|p| p.to_path_buf()) else {
                continue;
            };
            let Some(file_name) = pb.file_name().and_then(|n| n.to_str()).map(|s| s.to_string())
            else {
                continue;
            };
            ResolvedDocRoot::ExternalFile {
                id: cfg_root.id.clone(),
                parent_dir,
                file_name,
                file_path: pb,
            }
        } else {
            ResolvedDocRoot::ExternalFolder {
                id: cfg_root.id.clone(),
                root_dir: pb,
            }
        };
        root_jobs.push((resolved, cfg_root.id.clone(), info.name, cfg_root.kind.clone()));
    }

    let results: Vec<
        Result<Option<(KnowledgeGraphGalaxy, Vec<KnowledgeGraphNode>, Vec<KnowledgeGraphEdge>)>, String>,
    > = if root_jobs.len() >= 2 {
        std::thread::scope(|scope| {
            let handles: Vec<_> = root_jobs
                .iter()
                .map(|(root, gid, gname, gkind)| {
                    scope.spawn(move || collect_single_root_graph(root, gid, gname, gkind))
                })
                .collect();
            handles
                .into_iter()
                .map(|h| {
                    h.join()
                        .unwrap_or_else(|_| Err("知识星球图谱并发扫描任务异常中断".to_string()))
                })
                .collect()
        })
    } else {
        root_jobs
            .iter()
            .map(|(root, gid, gname, gkind)| collect_single_root_graph(root, gid, gname, gkind))
            .collect()
    };

    let mut galaxies = Vec::new();
    let mut nodes = Vec::new();
    let mut edges = Vec::new();
    for item in results {
        if let Some((g, mut r_nodes, mut r_edges)) = item? {
            galaxies.push(g);
            nodes.append(&mut r_nodes);
            edges.append(&mut r_edges);
        }
    }

    Ok(KnowledgeGraphPayload {
        galaxies,
        nodes,
        edges,
    })
}

/// 按所属根计算单篇文档历史快照目录（工作区沿用原哈希路径；外部根按 `ext-<rootId>` 子目录分组便于卸载整桶清理）
fn doc_history_bucket_dir_for_root(
    cache_dir: &Path,
    root: &ResolvedDocRoot,
    rel_path: &str,
) -> PathBuf {
    match root {
        ResolvedDocRoot::Workspace { data_dir, .. } => {
            doc_history_bucket_dir(cache_dir, data_dir, rel_path)
        }
        ResolvedDocRoot::ExternalFolder { id, .. } | ResolvedDocRoot::ExternalFile { id, .. } => {
            let mut hasher = Sha256::new();
            hasher.update(rel_path.as_bytes());
            let digest = format!("{:x}", hasher.finalize());
            cache_dir
                .join("doc-history")
                .join(format!("ext-{id}"))
                .join(&digest[..24])
        }
    }
}

/// 清理指定外部根在本机缓存目录中的全部单篇历史快照（卸载外部根时调用，防孤儿残留）
pub fn purge_doc_history_for_external_root(cache_dir: &Path, root_id: &str) {
    let clean_id = root_id.trim();
    if clean_id.is_empty()
        || !clean_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return;
    }
    let dir = cache_dir.join("doc-history").join(format!("ext-{clean_id}"));
    if dir.is_dir() {
        let _ = fs::remove_dir_all(&dir);
    }
}

/// 按指定根写入单篇本地历史快照（工作区沿用既有逻辑，外部根仅写本机缓存绝不污染用户目录）
pub fn record_doc_history_snapshot_in_root(
    cache_dir: &Path,
    root: &ResolvedDocRoot,
    rel_path: &str,
    content: &str,
    force_snapshot: bool,
) {
    if let ResolvedDocRoot::Workspace { data_dir, .. } = root {
        record_doc_history_snapshot_with_options(cache_dir, data_dir, rel_path, content, force_snapshot);
        return;
    }
    const MAX_HISTORY_PER_DOC: usize = 20;
    const COALESCE_WINDOW_MS: u64 = 30_000;
    const MAX_SNAPSHOT_BYTES: usize = 4 * 1024 * 1024;
    if content.is_empty() || content.len() > MAX_SNAPSHOT_BYTES {
        return;
    }
    let bucket = doc_history_bucket_dir_for_root(cache_dir, root, rel_path);
    if fs::create_dir_all(&bucket).is_err() {
        return;
    }
    let mut hasher = Sha256::new();
    hasher.update(content.as_bytes());
    let short_hash = format!("{:x}", hasher.finalize())[..8].to_string();
    let now_ms = system_time_ms(SystemTime::now());

    let mut existing: Vec<(u64, String, PathBuf, u64)> = Vec::new();
    if let Ok(rd) = fs::read_dir(&bucket) {
        for entry in rd.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if !name.ends_with(".md") {
                continue;
            }
            let stem = name.trim_end_matches(".md");
            let Some((ts_str, hash_part)) = stem.split_once('_') else {
                continue;
            };
            if let Ok(ts) = ts_str.parse::<u64>() {
                let len = entry.metadata().map(|m| m.len()).unwrap_or(0);
                existing.push((ts, hash_part.to_string(), path, len));
            }
        }
    }
    existing.sort_by_key(|item| item.0);

    if let Some((last_ts, last_hash, last_path, last_len)) = existing.last() {
        let last_hash_base = last_hash.split('_').next().unwrap_or(last_hash.as_str());
        let last_protected = last_hash.ends_with("_keep");
        if last_hash_base == short_hash.as_str() {
            if force_snapshot && !last_protected {
                let protected_dest = bucket.join(format!("{last_ts}_{short_hash}_keep.md"));
                let _ = fs::rename(last_path, protected_dest);
            }
            return;
        }
        let len_diff = last_len.abs_diff(content.len() as u64);
        if !force_snapshot
            && !last_protected
            && now_ms.saturating_sub(*last_ts) < COALESCE_WINDOW_MS
            && len_diff < 40
        {
            let _ = fs::remove_file(last_path);
            existing.pop();
        }
    }
    let file_name = if force_snapshot {
        format!("{now_ms}_{short_hash}_keep.md")
    } else {
        format!("{now_ms}_{short_hash}.md")
    };
    let _ = atomic_write_text(&bucket.join(&file_name), content);
    while existing.len() + 1 > MAX_HISTORY_PER_DOC {
        let oldest = existing.remove(0);
        let _ = fs::remove_file(oldest.2);
    }
}

/// 按指定根在重命名 / 移动后迁移单篇本地历史快照桶
pub fn migrate_doc_history_on_rename_in_root(
    cache_dir: &Path,
    root: &ResolvedDocRoot,
    old_rel_path: &str,
    new_rel_path: &str,
    moved_docs_new_rels: &[String],
) {
    if let ResolvedDocRoot::Workspace { data_dir, .. } = root {
        migrate_doc_history_on_rename(cache_dir, data_dir, old_rel_path, new_rel_path, moved_docs_new_rels);
        return;
    }
    let old_norm = old_rel_path.trim().replace('\\', "/").trim_matches('/').to_string();
    let new_norm = new_rel_path.trim().replace('\\', "/").trim_matches('/').to_string();
    if old_norm.is_empty() || new_norm.is_empty() || old_norm == new_norm {
        return;
    }
    let move_bucket = |old_doc: &str, new_doc: &str| {
        let src_dir = doc_history_bucket_dir_for_root(cache_dir, root, old_doc);
        if !src_dir.is_dir() {
            return;
        }
        let dst_dir = doc_history_bucket_dir_for_root(cache_dir, root, new_doc);
        if src_dir == dst_dir {
            return;
        }
        if dst_dir.exists() {
            let _ = fs::remove_dir_all(&dst_dir);
        }
        if let Some(p) = dst_dir.parent() {
            let _ = fs::create_dir_all(p);
        }
        let _ = fs::rename(&src_dir, &dst_dir);
    };
    if moved_docs_new_rels.is_empty() {
        move_bucket(&old_norm, &new_norm);
        return;
    }
    let new_prefix = format!("{new_norm}/");
    for new_doc in moved_docs_new_rels {
        if new_doc == &new_norm {
            move_bucket(&old_norm, new_doc);
        } else if let Some(rest) = new_doc.strip_prefix(&new_prefix) {
            move_bucket(&format!("{old_norm}/{rest}"), new_doc);
        }
    }
}

/// 按指定根列出单篇文档的全部本地历史快照元数据
pub fn list_doc_history_in_root(
    cache_dir: &Path,
    root: &ResolvedDocRoot,
    rel_path: &str,
) -> Result<Vec<DocHistoryEntry>, String> {
    if let ResolvedDocRoot::Workspace { data_dir, .. } = root {
        return list_doc_history(cache_dir, data_dir, rel_path);
    }
    let (norm, _) = resolve_doc_path_in_root(root, rel_path)?;
    let bucket = doc_history_bucket_dir_for_root(cache_dir, root, &norm);
    if !bucket.is_dir() {
        return Ok(Vec::new());
    }
    let mut items: Vec<DocHistoryEntry> = Vec::new();
    let rd = fs::read_dir(&bucket).map_err(|e| format!("读取历史快照目录失败: {e}"))?;
    for entry in rd.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name.ends_with(".md") {
            continue;
        }
        let stem = name.trim_end_matches(".md");
        let Some((ts_str, _)) = stem.split_once('_') else {
            continue;
        };
        let Ok(saved_at) = ts_str.parse::<u64>() else {
            continue;
        };
        let byte_len = entry.metadata().map(|m| m.len()).unwrap_or(0);
        let preview = fs::read_to_string(&path)
            .ok()
            .and_then(|txt| {
                txt.lines()
                    .map(str::trim)
                    .find(|l| !l.is_empty() && *l != "---")
                    .map(|l| l.chars().take(72).collect::<String>())
            })
            .unwrap_or_default();
        items.push(DocHistoryEntry {
            id: name.to_string(),
            saved_at,
            byte_len,
            preview,
        });
    }
    items.sort_by(|a, b| b.saved_at.cmp(&a.saved_at));
    Ok(items)
}

/// 按指定根读取单篇文档指定历史快照正文
pub fn read_doc_history_snapshot_in_root(
    cache_dir: &Path,
    root: &ResolvedDocRoot,
    rel_path: &str,
    snapshot_id: &str,
) -> Result<String, String> {
    if let ResolvedDocRoot::Workspace { data_dir, .. } = root {
        return read_doc_history_snapshot(cache_dir, data_dir, rel_path, snapshot_id);
    }
    let (norm, _) = resolve_doc_path_in_root(root, rel_path)?;
    let clean_id = snapshot_id.trim();
    if clean_id.is_empty()
        || !clean_id.ends_with(".md")
        || clean_id.contains('/')
        || clean_id.contains('\\')
        || clean_id.contains("..")
        || !clean_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-')
    {
        return Err("无效的历史快照标识".to_string());
    }
    let path = doc_history_bucket_dir_for_root(cache_dir, root, &norm).join(clean_id);
    fs::read_to_string(&path).map_err(|e| format!("读取历史快照失败: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static TEST_COUNTER: AtomicUsize = AtomicUsize::new(0);

    fn temp_dir(name: &str) -> PathBuf {
        let id = TEST_COUNTER.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!(
            "anchor_docs_test_{}_{}_{}",
            name,
            std::process::id(),
            id
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn rejects_path_traversal_and_non_md_writes() {
        let dir = temp_dir("sandbox");
        let tracker = SelfWriteTracker::default();
        assert!(resolve_doc_path(&dir, "../secret.md").is_err());
        assert!(resolve_doc_path(&dir, "/etc/passwd").is_err());
        assert!(resolve_doc_path(&dir, ".hidden/note.md").is_err());
        assert!(write_doc_file(&dir, "note.txt", "hi", &tracker).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn creates_lists_renames_searches_and_deletes_docs() {
        let dir = temp_dir("lifecycle");
        let tracker = SelfWriteTracker::default();

        create_doc_folder(&dir, "工作/方案", &tracker).unwrap();
        write_doc_file(
            &dir,
            "工作/方案/架构设计.md",
            "# 架构设计\n\n支持本地知识库与 Git 同步。\n",
            &tracker,
        )
        .unwrap();

        let tree = list_docs_tree(&dir).unwrap();
        assert!(tree.iter().any(|e| e.is_dir && e.rel_path == "工作"));
        assert!(tree.iter().any(|e| e.is_dir && e.rel_path == "工作/方案"));
        assert!(tree
            .iter()
            .any(|e| !e.is_dir && e.rel_path == "工作/方案/架构设计.md"));

        let loaded = read_doc_file(&dir, "工作/方案/架构设计.md").unwrap();
        assert!(loaded.content.contains("本地知识库"));

        let hits = search_docs(&dir, "知识库", 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].rel_path, "工作/方案/架构设计.md");

        let (moved, _) = rename_doc_entry_with_rewrites(
            &dir,
            "工作/方案/架构设计.md",
            "工作/架构设计-v2.md",
            &tracker,
        )
        .unwrap();
        assert_eq!(moved, "工作/架构设计-v2.md");
        assert!(read_doc_file(&dir, "工作/架构设计-v2.md").is_ok());

        // Cannot move folder into itself
        assert!(rename_doc_entry_with_rewrites(&dir, "工作", "工作/子目录", &tracker).is_err());

        let ws_root = ResolvedDocRoot::Workspace {
            data_dir: dir.clone(),
            docs_root: docs_root(&dir),
        };
        delete_doc_entry_in_root_with(&ws_root, "工作", &tracker, |p| {
            fs::remove_dir_all(p).map_err(|e| e.to_string())
        })
        .unwrap();
        assert!(list_docs_tree(&dir).unwrap().is_empty());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn imports_markdown_folder_recursively_preserving_structure_and_skipping_hidden() {
        let data = std::env::temp_dir().join(format!("anchor_docs_folder_data_{}", std::process::id()));
        let ext = std::env::temp_dir().join(format!("anchor_docs_folder_src_{}", std::process::id()));
        let _ = fs::remove_dir_all(&data);
        let _ = fs::remove_dir_all(&ext);

        let src_folder = ext.join("项目资料");
        fs::create_dir_all(src_folder.join("子目录")).unwrap();
        fs::create_dir_all(src_folder.join(".git")).unwrap();
        fs::create_dir_all(src_folder.join("纯二进制")).unwrap();
        fs::write(src_folder.join("总览.md"), "# 总览\n").unwrap();
        fs::write(src_folder.join("子目录").join("接口.markdown"), "# 接口\n").unwrap();
        fs::write(src_folder.join(".git").join("ignore.md"), "ignored").unwrap();
        fs::write(src_folder.join("纯二进制").join("a.bin"), &[0u8, 1, 2]).unwrap();

        let tracker = SelfWriteTracker::default();
        let res = import_md_folder_into_dir(&data, &src_folder, "工作", &tracker).unwrap();
        assert_eq!(res.root_folder_rel_path, "工作/项目资料");
        assert_eq!(res.imported_docs.len(), 2);
        assert!(res
            .imported_docs
            .iter()
            .any(|d| d.rel_path == "工作/项目资料/总览.md"));
        assert!(res
            .imported_docs
            .iter()
            .any(|d| d.rel_path == "工作/项目资料/子目录/接口.md"));

        let tree = list_docs_tree(&data).unwrap();
        assert!(!tree.iter().any(|e| e.rel_path.contains("纯二进制")));
        assert!(!tree.iter().any(|e| e.rel_path.contains(".git")));

        let res2 = import_md_folder_into_dir(&data, &src_folder, "工作", &tracker).unwrap();
        assert_eq!(res2.root_folder_rel_path, "工作/项目资料-1");
        assert_eq!(res2.imported_docs.len(), 2);

        assert!(import_md_folder_into_dir(&data, &docs_root(&data), "", &tracker).is_err());

        let _ = fs::remove_dir_all(&data);
        let _ = fs::remove_dir_all(&ext);
    }

    #[test]
    fn imports_mixed_dropped_files_and_folders_while_skipping_non_markdown() {
        let data = temp_dir("drop_data");
        let ext = temp_dir("drop_ext");
        let tracker = SelfWriteTracker::default();

        let md_file = ext.join("会议纪要.md");
        let txt_file = ext.join("ignore.txt");
        let sub_folder = ext.join("调研");
        fs::create_dir_all(&sub_folder).unwrap();
        fs::write(&md_file, "# 会议\n").unwrap();
        fs::write(&txt_file, "plain text").unwrap();
        fs::write(sub_folder.join("报告.markdown"), "# 报告\n").unwrap();

        let res = import_doc_paths_into_dir(
            &data,
            &[md_file, txt_file, sub_folder],
            "工作",
            &tracker,
        )
        .unwrap();

        assert_eq!(res.imported_docs.len(), 2);
        assert_eq!(res.imported_folders, vec!["工作/调研".to_string()]);
        assert_eq!(res.skipped_count, 1);
        assert!(res
            .imported_docs
            .iter()
            .any(|d| d.rel_path == "工作/会议纪要.md"));
        assert!(res
            .imported_docs
            .iter()
            .any(|d| d.rel_path == "工作/调研/报告.md"));

        let _ = fs::remove_dir_all(&data);
        let _ = fs::remove_dir_all(&ext);
    }

    #[test]
    fn external_root_prunes_code_only_dirs_and_detects_assets() {
        let ext = temp_dir("ext_prune");
        fs::create_dir_all(ext.join("src").join("components")).unwrap();
        fs::create_dir_all(ext.join("public").join("icons")).unwrap();
        fs::create_dir_all(ext.join("docs").join("guide.assets")).unwrap();
        fs::write(ext.join("src").join("components").join("App.tsx"), "export {};").unwrap();
        fs::write(ext.join("public").join("icons").join("logo.png"), &[0u8; 8]).unwrap();
        fs::write(ext.join("docs").join("guide.markdown"), "# 指南").unwrap();
        fs::write(ext.join("docs").join("guide.assets").join("a.png"), &[0u8; 8]).unwrap();

        let root = ResolvedDocRoot::ExternalFolder {
            id: "r_prune".to_string(),
            root_dir: ext.clone(),
        };
        let (entries, truncated) = list_docs_tree_in_root(&root).unwrap();
        assert!(!truncated);
        // 仅保留含文档的 docs 目录与 guide.markdown；纯代码目录 src / public 与 .assets 均隐藏
        let paths: Vec<&str> = entries.iter().map(|e| e.rel_path.as_str()).collect();
        assert_eq!(paths, vec!["docs", "docs/guide.markdown"]);
        assert_eq!(entries[1].has_assets, Some(true));

        let _ = fs::remove_dir_all(&ext);
    }

    #[test]
    fn external_root_preserves_crlf_and_utf8_bom_on_write() {
        let ext = temp_dir("ext_crlf");
        let tracker = SelfWriteTracker::default();
        let file_path = ext.join("win.md");
        let mut initial = vec![0xEFu8, 0xBB, 0xBF];
        initial.extend_from_slice(b"# Title\r\nLine 1\r\n");
        fs::write(&file_path, &initial).unwrap();

        let root = ResolvedDocRoot::ExternalFolder {
            id: "r_crlf".to_string(),
            root_dir: ext.clone(),
        };
        let loaded = read_doc_file_in_root(&root, "win.md").unwrap();
        assert_eq!(loaded.content, "# Title\nLine 1\n");

        write_doc_file_in_root(&root, "win.md", "# Title\nLine 2\n", &tracker).unwrap();
        let disk = fs::read(&file_path).unwrap();
        assert!(disk.starts_with(&[0xEF, 0xBB, 0xBF]));
        assert_eq!(&disk[3..], b"# Title\r\nLine 2\r\n");

        // 非 UTF-8 文件拒绝读取且不覆盖
        let bad_file = ext.join("gbk.md");
        fs::write(&bad_file, &[0xC4, 0xE3, 0xBA, 0xC3]).unwrap();
        assert!(read_doc_file_in_root(&root, "gbk.md").is_err());

        let _ = fs::remove_dir_all(&ext);
    }

    #[test]
    fn external_root_rename_moves_assets_on_confirm_rejects_conflict_and_skips_incoming_links() {
        let ext = temp_dir("ext_rename_assets");
        let tracker = SelfWriteTracker::default();
        fs::create_dir_all(ext.join("old.assets")).unwrap();
        fs::create_dir_all(ext.join("sub")).unwrap();
        fs::write(ext.join("old.assets").join("shot.png"), &[0u8; 8]).unwrap();
        fs::write(
            ext.join("old.md"),
            "# 标题\n![图](old.assets/shot.png)\n```md\n![忽略](old.assets/shot.png)\n```\n",
        )
        .unwrap();
        fs::write(ext.join("other.md"), "参考 [旧文档](./old.md)\n").unwrap();

        let root = ResolvedDocRoot::ExternalFolder {
            id: "r_ren".to_string(),
            root_dir: ext.clone(),
        };

        // 1. 目标存在同名 .assets 时拒绝整个操作且原文档与资源原封不动
        fs::create_dir_all(ext.join("sub").join("taken.assets")).unwrap();
        assert!(rename_doc_entry_in_root(&root, "old.md", "sub/taken.md", true, &tracker).is_err());
        assert!(ext.join("old.md").exists());
        assert!(ext.join("old.assets").is_dir());

        // 2. move_assets = true：连带移动 .assets/ 并改写本文档内引用（跳过代码块），绝不改写 other.md 入链
        let res = rename_doc_entry_in_root(&root, "old.md", "sub/fresh.md", true, &tracker).unwrap();
        assert_eq!(res.new_rel_path, "sub/fresh.md");
        assert!(res.assets_moved);
        assert_eq!(res.rewritten_paths, vec!["sub/fresh.md".to_string()]);
        assert!(!ext.join("old.assets").exists());
        assert!(ext.join("sub").join("fresh.assets").join("shot.png").is_file());
        let moved_body = fs::read_to_string(ext.join("sub").join("fresh.md")).unwrap();
        assert!(moved_body.contains("![图](fresh.assets/shot.png)"));
        assert!(moved_body.contains("![忽略](old.assets/shot.png)"));
        // 其他文档指向它的链接绝对不能被改写（对齐 Typora）
        assert_eq!(
            fs::read_to_string(ext.join("other.md")).unwrap(),
            "参考 [旧文档](./old.md)\n"
        );

        // 3. move_assets = false：只移动文档，不动 .assets/ 也不改写正文
        let res2 =
            rename_doc_entry_in_root(&root, "sub/fresh.md", "sub/only-doc.md", false, &tracker)
                .unwrap();
        assert!(!res2.assets_moved);
        assert!(res2.rewritten_paths.is_empty());
        assert!(ext.join("sub").join("fresh.assets").is_dir());
        assert!(fs::read_to_string(ext.join("sub").join("only-doc.md"))
            .unwrap()
            .contains("![图](fresh.assets/shot.png)"));

        let _ = fs::remove_dir_all(&ext);
    }

    #[test]
    fn trash_delete_failure_never_falls_back_to_permanent_removal() {
        let ws = temp_dir("trash_guard_ws");
        let tracker = SelfWriteTracker::default();
        write_doc_file(&ws, "keep.md", "# 重要", &tracker).unwrap();
        let root = ResolvedDocRoot::Workspace {
            data_dir: ws.clone(),
            docs_root: docs_root(&ws),
        };

        let err = delete_doc_entry_in_root_with(&root, "keep.md", &tracker, |_| {
            Err("模拟网络盘不支持回收站".to_string())
        });
        assert!(err.is_err());
        // 回收失败后原文件必须完整保留，绝不永久删除
        assert!(docs_root(&ws).join("keep.md").is_file());

        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn external_history_and_search_index_purge_cleanly_on_unmount() {
        let ext = temp_dir("ext_purge");
        let cache = temp_dir("ext_cache");
        let tracker = SelfWriteTracker::default();
        let root = ResolvedDocRoot::ExternalFolder {
            id: "r_clean".to_string(),
            root_dir: ext.clone(),
        };
        write_doc_file_in_root(&root, "note.md", "# 搜索词 AnchorExtTest\n", &tracker).unwrap();
        record_doc_history_snapshot_in_root(&cache, &root, "note.md", "# 搜索词 AnchorExtTest\n", true);
        assert_eq!(list_doc_history_in_root(&cache, &root, "note.md").unwrap().len(), 1);
        let hits = search_docs_in_root(&root, "AnchorExtTest", 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert!(hits[0].score > 0);

        purge_doc_history_for_external_root(&cache, "r_clean");
        purge_search_index_for_path(&ext);
        assert!(list_doc_history_in_root(&cache, &root, "note.md").unwrap().is_empty());

        let _ = fs::remove_dir_all(&ext);
        let _ = fs::remove_dir_all(&cache);
    }

    #[test]
    fn builds_multi_galaxy_knowledge_graph_with_incremental_cache_and_syntax_guards() {
        let ws = temp_dir("graph_ws");
        let ext_dir = temp_dir("graph_ext");
        let ext_file_dir = temp_dir("graph_file");
        let missing_dir = temp_dir("graph_missing");
        let _ = fs::remove_dir_all(&missing_dir);
        let tracker = SelfWriteTracker::default();

        // 工作区文档：包含有效相对链接、%20 空格编码、成对括号路径、#章节锚点、自环、重复引用、PDF 引用、围栏/行内代码伪链接与图片
        write_doc_file(
            &ws,
            "架构/总览.md",
            concat!(
                "# 总览\n\n",
                "参考 [设计 (v1)](./设计%20(v1).md#核心) 与 [设计再引](./设计 (v1).md)。\n",
                "查阅 [白皮书](../白皮书.pdf) 与 [自环](./总览.md)。\n",
                "![图](../attachments/a.md)\n",
                "![外层[内]](../孤星.md)\n",
                "行内代码 `[忽略](../孤星.md)` 不应建立连线。\n",
                "```markdown\n",
                "[围栏忽略](../孤星.md)\n",
                "```\n",
                "跨根尝试 [越界](../../graph_ext/guide.markdown) 不应串线。\n"
            ),
            &tracker,
        )
        .unwrap();
        write_doc_file(
            &ws,
            "架构/设计 (v1).md",
            "回链 [总览](./总览.md) 与大小写 [总览小写](./总览.MD)\n",
            &tracker,
        )
        .unwrap();
        write_doc_file(&ws, "孤星.md", "# 孤立文档\n", &tracker).unwrap();
        fs::write(docs_root(&ws).join("白皮书.pdf"), b"%PDF-1.4 mock").unwrap();

        // 外部文件夹根：验证 .markdown 扩展名与同根隔离
        let ext_root = ResolvedDocRoot::ExternalFolder {
            id: "r_ext".to_string(),
            root_dir: ext_dir.clone(),
        };
        write_doc_file_in_root(&ext_root, "guide.markdown", "参见 [细节](./detail.md)\n", &tracker)
            .unwrap();
        write_doc_file_in_root(&ext_root, "detail.md", "# 细节\n", &tracker).unwrap();

        // 外部单文件根：作为独立单星系出现
        let single_path = ext_file_dir.join("单篇计划.md");
        fs::write(&single_path, "# 计划\n").unwrap();

        let roots = vec![
            DocRootConfig {
                id: "r_ext".to_string(),
                path: ext_dir.to_string_lossy().to_string(),
                kind: "folder".to_string(),
                added_at: 1,
            },
            DocRootConfig {
                id: "r_single".to_string(),
                path: single_path.to_string_lossy().to_string(),
                kind: "file".to_string(),
                added_at: 2,
            },
            DocRootConfig {
                id: "r_offline".to_string(),
                path: missing_dir.to_string_lossy().to_string(),
                kind: "folder".to_string(),
                added_at: 3,
            },
        ];

        let graph = build_knowledge_graph(&ws, &roots).unwrap();
        // 离线根自动跳过，仅保留工作区 + 在线外部文件夹 + 在线单文件 3 个星系
        assert_eq!(graph.galaxies.len(), 3);
        assert!(graph.galaxies.iter().all(|g| g.id != "r_offline"));

        // 重复引用合并为 weight=2，自环/代码/图片/越界全部排除，孤星无连线
        assert!(graph.edges.iter().any(|e| e.source == "架构/总览.md"
            && e.target == "架构/设计 (v1).md"
            && e.weight == 2));
        assert!(graph
            .edges
            .iter()
            .any(|e| e.source == "架构/总览.md" && e.target == "白皮书.pdf" && e.weight == 1));
        assert!(graph.edges.iter().any(|e| e.source == "架构/设计 (v1).md"
            && e.target == "架构/总览.md"
            && e.weight == 2));
        assert!(graph.edges.iter().all(|e| e.target != "孤星.md"));
        assert!(graph.edges.iter().all(|e| e.source != e.target));
        assert!(graph.edges.iter().any(|e| e.source == ".ext/r_ext/guide.markdown"
            && e.target == ".ext/r_ext/detail.md"
            && e.weight == 1));
        assert_eq!(
            graph
                .nodes
                .iter()
                .find(|n| n.path == ".ext/r_single/单篇计划.md")
                .map(|n| n.galaxy_id.as_str()),
            Some("r_single")
        );

        let pdf_node = graph.nodes.iter().find(|n| n.path == "白皮书.pdf").unwrap();
        assert!(pdf_node.is_pdf);
        assert_eq!(pdf_node.title, "白皮书.pdf");
        assert_eq!(pdf_node.in_degree, 1);

        // 更新文件并确保增量缓存按时间戳/字节数失效刷新
        write_doc_file(&ws, "孤星.md", "新增引用 [总览](./架构/总览.md)\n", &tracker).unwrap();
        let refreshed = build_knowledge_graph(&ws, &roots).unwrap();
        assert!(refreshed
            .edges
            .iter()
            .any(|e| e.source == "孤星.md" && e.target == "架构/总览.md"));

        purge_search_index_for_path(&docs_root(&ws));
        purge_search_index_for_path(&ext_dir);
        purge_search_index_for_path(&single_path);
        let _ = fs::remove_dir_all(&ws);
        let _ = fs::remove_dir_all(&ext_dir);
        let _ = fs::remove_dir_all(&ext_file_dir);
    }
}
