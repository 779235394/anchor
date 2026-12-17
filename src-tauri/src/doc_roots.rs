use crate::docs::{docs_root, percent_decode_utf8};
use crate::storage::{atomic_write_bytes, AppConfig, SelfWriteTracker};
use chrono::Local;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

/// 最多同时挂载的外部知识库根数量上限
pub const MAX_DOC_ROOTS: usize = 20;
/// 外部根读取单个资源图片文件的体积上限（30 MB）
pub const MAX_EXTERNAL_ASSET_BYTES: usize = 30 * 1024 * 1024;

/// 持久化在本机 `config.json` 中的外部知识库根配置（绝不写入用户文件夹或 Git）
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DocRootConfig {
    pub id: String,
    pub path: String,
    /// 根类型：`"folder"` 或 `"file"`
    pub kind: String,
    pub added_at: u64,
}

/// 返回前端展示的外部根运行态信息
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DocRootInfo {
    pub id: String,
    pub path: String,
    pub kind: String,
    pub added_at: u64,
    pub name: String,
    pub available: bool,
    /// 单文件根在自身根内的相对路径（即文件名）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_rel_path: Option<String>,
}

/// 挂载新文件夹根时被自动并入的旧单文件根迁移记录
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AbsorbedFileRoot {
    pub old_root_id: String,
    pub file_name: String,
    pub new_rel_path: String,
}

/// 选择 / 挂载 / 重新定位外部根的统一返回结构
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PickDocRootResult {
    /// 结果类型：`mounted` | `existing` | `workspaceDoc` | `workspaceDir` | `relocated`
    pub outcome: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub root: Option<DocRootInfo>,
    /// 目标在所属根内的相对路径
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rel_path: Option<String>,
    /// 被自动并入的旧单文件根列表
    #[serde(default)]
    pub absorbed_file_roots: Vec<AbsorbedFileRoot>,
}

/// 系统级打开（打开方式 / 拖到程序坞 / 命令行参数）的处理结果
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemOpenPathResult {
    /// 结果类型：`workspaceDoc` | `workspaceDir` | `externalDoc` | `externalFolder` | `ignored`
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub root_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rel_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(default)]
    pub absorbed_file_roots: Vec<AbsorbedFileRoot>,
}

/// 经后端校验解析后的有效知识库根句柄
#[derive(Debug, Clone)]
pub enum ResolvedDocRoot {
    Workspace {
        data_dir: PathBuf,
        docs_root: PathBuf,
    },
    ExternalFolder {
        id: String,
        root_dir: PathBuf,
    },
    ExternalFile {
        id: String,
        parent_dir: PathBuf,
        file_name: String,
        file_path: PathBuf,
    },
}

impl ResolvedDocRoot {
    /// 判断是否为外部挂载根（文件夹或单文件）
    pub fn is_external(&self) -> bool {
        !matches!(self, ResolvedDocRoot::Workspace { .. })
    }

    /// 获取该根在文件系统上的基准目录（工作区为 `docs/`，单文件根为其父目录）
    pub fn base_dir(&self) -> &Path {
        match self {
            ResolvedDocRoot::Workspace { docs_root, .. } => docs_root,
            ResolvedDocRoot::ExternalFolder { root_dir, .. } => root_dir,
            ResolvedDocRoot::ExternalFile { parent_dir, .. } => parent_dir,
        }
    }

    /// 获取外部根编号（工作区返回 `None`）
    pub fn root_id(&self) -> Option<&str> {
        match self {
            ResolvedDocRoot::Workspace { .. } => None,
            ResolvedDocRoot::ExternalFolder { id, .. } => Some(id.as_str()),
            ResolvedDocRoot::ExternalFile { id, .. } => Some(id.as_str()),
        }
    }
}

/// 冷启动阶段暂存系统传入待打开路径的进程级队列
pub struct PendingOpenPathsState {
    queue: Mutex<Vec<PathBuf>>,
    frontend_ready: AtomicBool,
}

impl Default for PendingOpenPathsState {
    fn default() -> Self {
        Self {
            queue: Mutex::new(Vec::new()),
            frontend_ready: AtomicBool::new(false),
        }
    }
}

impl PendingOpenPathsState {
    /// 将待打开路径追加进冷启动队列
    pub fn enqueue(&self, paths: Vec<PathBuf>) {
        if paths.is_empty() {
            return;
        }
        let mut guard = self.queue.lock().unwrap_or_else(|e| e.into_inner());
        guard.extend(paths);
    }

    /// 标记前端已就绪并一次性取出全部暂存路径
    pub fn mark_ready_and_drain(&self) -> Vec<PathBuf> {
        self.frontend_ready.store(true, Ordering::SeqCst);
        let mut guard = self.queue.lock().unwrap_or_else(|e| e.into_inner());
        std::mem::take(&mut *guard)
    }

    /// 查询前端是否已完成启动监听就绪
    pub fn is_frontend_ready(&self) -> bool {
        self.frontend_ready.load(Ordering::SeqCst)
    }
}

/// 生成当前 Unix 毫秒时间戳
fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

/// 生成随机稳定的外部根编号（16 位十六进制，不随路径改名或重定位变化）
pub fn generate_root_id() -> String {
    let mut bytes = [0u8; 8];
    if getrandom::getrandom(&mut bytes).is_err() {
        let ts = now_millis().to_le_bytes();
        bytes.copy_from_slice(&ts);
    }
    let mut out = String::with_capacity(16);
    for b in bytes {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

/// 词法规范化路径（在目标不存在时也可稳定消除 `.` 与 `..`）
fn lexical_clean_path(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::Prefix(p) => out.push(p.as_os_str()),
            Component::RootDir => out.push(comp.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            Component::Normal(s) => out.push(s),
        }
    }
    out
}

/// 将任意操作系统路径规范化为可跨平台可靠比较的 POSIX 键串
pub fn normalize_path_for_compare(path: &Path) -> String {
    let resolved = fs::canonicalize(path).unwrap_or_else(|_| lexical_clean_path(path));
    let mut raw = resolved.to_string_lossy().to_string();
    // 剥离 Windows `canonicalize` 生成的扩展长度 UNC 前缀 `\\?\`
    if let Some(stripped) = raw.strip_prefix(r"\\?\UNC\") {
        raw = format!("//{stripped}");
    } else if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        raw = stripped.to_string();
    }
    let mut posix = raw.replace('\\', "/");
    while posix.len() > 1 && posix.ends_with('/') {
        if posix.len() == 3 && posix.as_bytes()[1] == b':' {
            break;
        }
        posix.pop();
    }
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        posix = posix.to_lowercase();
    }
    posix
}

/// 判断路径 `child` 是否等于或严格位于 `parent` 内部
pub fn path_is_inside_or_eq(child: &Path, parent: &Path) -> bool {
    let c = normalize_path_for_compare(child);
    let p = normalize_path_for_compare(parent);
    if c == p {
        return true;
    }
    if p == "/" {
        return c.starts_with('/');
    }
    if p.ends_with('/') {
        return c.starts_with(&p);
    }
    c.starts_with(&format!("{p}/"))
}

/// 判断两个路径是否存在相等或父子包含重叠关系
pub fn paths_overlap(a: &Path, b: &Path) -> bool {
    path_is_inside_or_eq(a, b) || path_is_inside_or_eq(b, a)
}

/// 当 `child` 位于 `parent` 内部或相等时，返回保留原始大小写的 POSIX 相对路径
pub fn relative_posix_if_inside(child: &Path, parent: &Path) -> Option<String> {
    if !path_is_inside_or_eq(child, parent) {
        return None;
    }
    let c_real = fs::canonicalize(child).unwrap_or_else(|_| lexical_clean_path(child));
    let p_real = fs::canonicalize(parent).unwrap_or_else(|_| lexical_clean_path(parent));
    if let Ok(rel) = c_real.strip_prefix(&p_real) {
        let joined = rel
            .components()
            .map(|comp| comp.as_os_str().to_string_lossy().to_string())
            .collect::<Vec<_>>()
            .join("/");
        return Some(joined);
    }
    // 大小写不一致但逻辑等价时，按规范段数截取原始尾部段
    let c_norm = normalize_path_for_compare(&c_real);
    let p_norm = normalize_path_for_compare(&p_real);
    if c_norm == p_norm {
        return Some(String::new());
    }
    let c_segs: Vec<String> = c_real
        .components()
        .map(|comp| comp.as_os_str().to_string_lossy().to_string())
        .collect();
    let p_segs: Vec<String> = p_real
        .components()
        .map(|comp| comp.as_os_str().to_string_lossy().to_string())
        .collect();
    if c_segs.len() > p_segs.len() {
        return Some(c_segs[p_segs.len()..].join("/"));
    }
    Some(String::new())
}

/// 判断文件名是否为外部根支持的 Markdown 扩展名（`.md` / `.markdown`）
pub fn is_external_markdown_name(name: &str) -> bool {
    let lower = name.to_lowercase();
    lower.ends_with(".md") || lower.ends_with(".markdown")
}

/// 判断文件名是否为严格 `.md` 扩展名（工作区知识库专用）
pub fn is_workspace_md_name(name: &str) -> bool {
    name.to_lowercase().ends_with(".md")
}

/// 汇总本机配置中受保护的工作区数据目录（同时覆盖本地模式与 Git 模式）
fn protected_workspace_dirs(cfg: &AppConfig) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    for raw in [
        cfg.local_data_dir.trim(),
        cfg.git_data_dir.trim(),
        cfg.data_dir.trim(),
    ] {
        if raw.is_empty() {
            continue;
        }
        let pb = PathBuf::from(raw);
        if !dirs.iter().any(|existing: &PathBuf| {
            normalize_path_for_compare(existing) == normalize_path_for_compare(&pb)
        }) {
            dirs.push(pb);
        }
    }
    dirs
}

/// 校验路径是否与双模式 Anchor 工作区目录重叠（若处于当前工作区 `docs/` 内则给出直达结果）
fn check_workspace_boundary(
    cfg: &AppConfig,
    target: &Path,
    is_folder: bool,
) -> Result<Option<PickDocRootResult>, String> {
    let active_dir = cfg.active_data_dir();
    let active_docs_dir = docs_root(&active_dir);

    // 1. 优先识别当前工作区 `docs/` 内部的目录或 `.md` 文件
    if let Some(rel_in_docs) = relative_posix_if_inside(target, &active_docs_dir) {
        if is_folder {
            return Ok(Some(PickDocRootResult {
                outcome: "workspaceDir".to_string(),
                root: None,
                rel_path: Some(rel_in_docs),
                absorbed_file_roots: Vec::new(),
            }));
        }
        if !is_workspace_md_name(&rel_in_docs) {
            return Err("工作区知识库仅支持 .md 格式文档，不能将工作区内其他文件作为外部文档打开".to_string());
        }
        return Ok(Some(PickDocRootResult {
            outcome: "workspaceDoc".to_string(),
            root: None,
            rel_path: Some(rel_in_docs),
            absorbed_file_roots: Vec::new(),
        }));
    }

    // 2. 禁止与本地模式或 Git 模式任一数据目录存在任何重叠（相等 / 父目录 / 子目录）
    for ws_dir in protected_workspace_dirs(cfg) {
        if paths_overlap(target, &ws_dir) {
            return Err("该位置属于或包含 Anchor 工作区目录，不能作为外部文件夹挂载".to_string());
        }
    }

    Ok(None)
}

/// 提取路径展示名称（文件夹名或文件名）
pub fn display_name_for_path(path: &Path) -> String {
    path.file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| path.to_string_lossy().to_string())
}

/// 根据持久化配置构造带实时可用性检测的外部根展示信息
pub fn build_doc_root_info(root: &DocRootConfig) -> DocRootInfo {
    let pb = PathBuf::from(&root.path);
    let available = if root.kind == "file" {
        pb.is_file()
    } else {
        pb.is_dir()
    };
    let name = display_name_for_path(&pb);
    let file_rel_path = if root.kind == "file" {
        Some(name.clone())
    } else {
        None
    };
    DocRootInfo {
        id: root.id.clone(),
        path: root.path.clone(),
        kind: root.kind.clone(),
        added_at: root.added_at,
        name,
        available,
        file_rel_path,
    }
}

/// 列出全部已挂载外部根及其当前可用状态
pub fn list_doc_roots(cfg: &AppConfig) -> Vec<DocRootInfo> {
    cfg.doc_roots.iter().map(build_doc_root_info).collect()
}

/// 根据可选 `root_id` 解析合法的知识库根句柄（外部根必须在已登记列表中）
pub fn resolve_doc_root(
    cfg: &AppConfig,
    root_id: Option<&str>,
) -> Result<ResolvedDocRoot, String> {
    let Some(rid) = root_id.map(str::trim).filter(|s| !s.is_empty()) else {
        let data_dir = cfg.active_data_dir();
        let docs_dir = docs_root(&data_dir);
        return Ok(ResolvedDocRoot::Workspace {
            data_dir,
            docs_root: docs_dir,
        });
    };

    let Some(entry) = cfg.doc_roots.iter().find(|r| r.id == rid) else {
        return Err("外部文件夹未挂载或已被移除，已拒绝访问".to_string());
    };
    let pb = PathBuf::from(&entry.path);
    if entry.kind == "file" {
        if !pb.is_file() {
            return Err(format!("找不到该文件：{}", entry.path));
        }
        let parent_dir = pb
            .parent()
            .ok_or_else(|| "无法解析该文件所在目录".to_string())?
            .to_path_buf();
        let file_name = pb
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| "无法识别文件名".to_string())?
            .to_string();
        Ok(ResolvedDocRoot::ExternalFile {
            id: entry.id.clone(),
            parent_dir,
            file_name,
            file_path: pb,
        })
    } else {
        if !pb.is_dir() {
            return Err(format!("找不到该文件夹：{}", entry.path));
        }
        Ok(ResolvedDocRoot::ExternalFolder {
            id: entry.id.clone(),
            root_dir: pb,
        })
    }
}

/// 挂载一个外部文件夹根（严格执行工作区防重叠、子目录直达、父子冲突拦截与单文件根自动并入）
pub fn mount_folder_root(
    cfg: &mut AppConfig,
    folder: &Path,
) -> Result<PickDocRootResult, String> {
    if !folder.is_dir() {
        return Err(format!("目标文件夹不存在：{}", folder.display()));
    }
    let canon_folder = fs::canonicalize(folder).unwrap_or_else(|_| lexical_clean_path(folder));

    if let Some(ws_hit) = check_workspace_boundary(cfg, &canon_folder, true)? {
        return Ok(ws_hit);
    }

    // 检查是否与已有文件夹根重叠
    for existing in &cfg.doc_roots {
        if existing.kind != "folder" {
            continue;
        }
        let existing_path = PathBuf::from(&existing.path);
        // 新文件夹等于或位于已挂载文件夹根内部 → 直接复用已有根并定位
        if let Some(rel) = relative_posix_if_inside(&canon_folder, &existing_path) {
            return Ok(PickDocRootResult {
                outcome: "existing".to_string(),
                root: Some(build_doc_root_info(existing)),
                rel_path: Some(rel),
                absorbed_file_roots: Vec::new(),
            });
        }
        // 新文件夹包含已挂载的文件夹根 → 拒绝并提示先移除
        if path_is_inside_or_eq(&existing_path, &canon_folder) {
            let name = display_name_for_path(&existing_path);
            return Err(format!("与已挂载的「{name}」重叠，请先从侧栏移除后再打开上级目录"));
        }
    }

    // 找出将被该新文件夹根自动并入的旧单文件根
    let mut absorbed: Vec<AbsorbedFileRoot> = Vec::new();
    let mut keep_roots: Vec<DocRootConfig> = Vec::with_capacity(cfg.doc_roots.len());
    for existing in cfg.doc_roots.iter() {
        if existing.kind == "file" {
            let file_pb = PathBuf::from(&existing.path);
            if let Some(rel) = relative_posix_if_inside(&file_pb, &canon_folder) {
                if !rel.is_empty() {
                    absorbed.push(AbsorbedFileRoot {
                        old_root_id: existing.id.clone(),
                        file_name: display_name_for_path(&file_pb),
                        new_rel_path: rel,
                    });
                    continue;
                }
            }
        }
        keep_roots.push(existing.clone());
    }

    if keep_roots.len() >= MAX_DOC_ROOTS {
        return Err(format!(
            "已挂载外部文件夹数量已达上限（{MAX_DOC_ROOTS} 个），请先从侧栏移除部分文件夹"
        ));
    }

    let new_root = DocRootConfig {
        id: generate_root_id(),
        path: canon_folder.to_string_lossy().to_string(),
        kind: "folder".to_string(),
        added_at: now_millis(),
    };
    let info = build_doc_root_info(&new_root);
    keep_roots.push(new_root);
    cfg.doc_roots = keep_roots;

    Ok(PickDocRootResult {
        outcome: "mounted".to_string(),
        root: Some(info),
        rel_path: None,
        absorbed_file_roots: absorbed,
    })
}

/// 打开并挂载单个外部 Markdown 文件（若位于工作区或已挂载根内则直接定位打开）
pub fn mount_file_root(
    cfg: &mut AppConfig,
    file_path: &Path,
) -> Result<PickDocRootResult, String> {
    if !file_path.is_file() {
        return Err(format!("目标文件不存在：{}", file_path.display()));
    }
    let file_name = file_path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "无法识别文件名".to_string())?;
    if !is_external_markdown_name(file_name) {
        return Err("单文件打开仅支持 .md 或 .markdown 格式文档".to_string());
    }

    let canon_file = fs::canonicalize(file_path).unwrap_or_else(|_| lexical_clean_path(file_path));

    if let Some(ws_hit) = check_workspace_boundary(cfg, &canon_file, false)? {
        return Ok(ws_hit);
    }

    // 优先命中已挂载的文件夹根或相同单文件根
    for existing in &cfg.doc_roots {
        let existing_path = PathBuf::from(&existing.path);
        if existing.kind == "folder" {
            if let Some(rel) = relative_posix_if_inside(&canon_file, &existing_path) {
                if !rel.is_empty() {
                    return Ok(PickDocRootResult {
                        outcome: "existing".to_string(),
                        root: Some(build_doc_root_info(existing)),
                        rel_path: Some(rel),
                        absorbed_file_roots: Vec::new(),
                    });
                }
            }
        } else if normalize_path_for_compare(&canon_file)
            == normalize_path_for_compare(&existing_path)
        {
            let info = build_doc_root_info(existing);
            let rel = info.file_rel_path.clone();
            return Ok(PickDocRootResult {
                outcome: "existing".to_string(),
                root: Some(info),
                rel_path: rel,
                absorbed_file_roots: Vec::new(),
            });
        }
    }

    if cfg.doc_roots.len() >= MAX_DOC_ROOTS {
        return Err(format!(
            "已挂载外部项数量已达上限（{MAX_DOC_ROOTS} 个），请先从侧栏移除部分项"
        ));
    }

    let new_root = DocRootConfig {
        id: generate_root_id(),
        path: canon_file.to_string_lossy().to_string(),
        kind: "file".to_string(),
        added_at: now_millis(),
    };
    let info = build_doc_root_info(&new_root);
    let rel = info.file_rel_path.clone();
    cfg.doc_roots.push(new_root);

    Ok(PickDocRootResult {
        outcome: "mounted".to_string(),
        root: Some(info),
        rel_path: rel,
        absorbed_file_roots: Vec::new(),
    })
}

/// 重新定位不可用的外部根，保留原 `id` 使已开标签、收藏与单篇历史不失效
pub fn relocate_doc_root(
    cfg: &mut AppConfig,
    relocate_id: &str,
    new_path: &Path,
) -> Result<PickDocRootResult, String> {
    let idx = cfg
        .doc_roots
        .iter()
        .position(|r| r.id == relocate_id)
        .ok_or_else(|| "找不到需要重新定位的外部根记录".to_string())?;
    let is_folder = cfg.doc_roots[idx].kind != "file";

    if is_folder {
        if !new_path.is_dir() {
            return Err("请选择有效的文件夹进行重新定位".to_string());
        }
    } else {
        if !new_path.is_file() {
            return Err("请选择有效的 Markdown 文档进行重新定位".to_string());
        }
        let fname = new_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("");
        if !is_external_markdown_name(fname) {
            return Err("单文件重新定位仅支持 .md 或 .markdown 格式文档".to_string());
        }
    }

    let canon = fs::canonicalize(new_path).unwrap_or_else(|_| lexical_clean_path(new_path));

    // 不允许重新定位到工作区目录（或包含工作区）
    if check_workspace_boundary(cfg, &canon, is_folder)?.is_some() {
        return Err("不能将外部根重新定位到 Anchor 工作区内部".to_string());
    }

    // 不允许与其他已挂载根重叠
    for (i, other) in cfg.doc_roots.iter().enumerate() {
        if i == idx {
            continue;
        }
        let other_pb = PathBuf::from(&other.path);
        if paths_overlap(&canon, &other_pb) {
            let other_name = display_name_for_path(&other_pb);
            return Err(format!("所选位置与已挂载的「{other_name}」重叠，请选择其他目录"));
        }
    }

    cfg.doc_roots[idx].path = canon.to_string_lossy().to_string();
    let info = build_doc_root_info(&cfg.doc_roots[idx]);
    let rel = info.file_rel_path.clone();
    Ok(PickDocRootResult {
        outcome: "relocated".to_string(),
        root: Some(info),
        rel_path: rel,
        absorbed_file_roots: Vec::new(),
    })
}

/// 将已挂载的单文件根升级挂载为其所在父文件夹（由后端自行读取父目录，前端不传路径）
pub fn mount_file_root_parent(
    cfg: &mut AppConfig,
    file_root_id: &str,
) -> Result<PickDocRootResult, String> {
    let entry = cfg
        .doc_roots
        .iter()
        .find(|r| r.id == file_root_id)
        .ok_or_else(|| "找不到该单文件挂载记录".to_string())?
        .clone();
    if entry.kind != "file" {
        return Err("仅单文件根支持挂载所在文件夹".to_string());
    }
    let file_pb = PathBuf::from(&entry.path);
    let parent_dir = file_pb
        .parent()
        .ok_or_else(|| "无法获取该文件所在文件夹".to_string())?
        .to_path_buf();
    mount_folder_root(cfg, &parent_dir)
}

/// 从配置中移除指定外部根（绝不删除用户磁盘文件）
pub fn unmount_doc_root(cfg: &mut AppConfig, root_id: &str) -> Option<DocRootConfig> {
    let idx = cfg.doc_roots.iter().position(|r| r.id == root_id)?;
    Some(cfg.doc_roots.remove(idx))
}

/// 当用户切换 Anchor 数据目录或存储模式后，自动卸载与新数据目录重叠的外部根（绝不删文件）
pub fn prune_overlapping_roots_for_data_dirs(cfg: &mut AppConfig) -> Vec<DocRootConfig> {
    let protected = protected_workspace_dirs(cfg);
    let mut removed = Vec::new();
    let mut kept = Vec::with_capacity(cfg.doc_roots.len());
    for root in cfg.doc_roots.drain(..) {
        let pb = PathBuf::from(&root.path);
        if protected.iter().any(|ws| paths_overlap(&pb, ws)) {
            removed.push(root);
        } else {
            kept.push(root);
        }
    }
    cfg.doc_roots = kept;
    removed
}

/// 统一处理单个系统级打开路径（来自 macOS `Opened` 或 Windows 命令行 / 单实例转发）
pub fn handle_system_open_path(cfg: &mut AppConfig, path: &Path) -> SystemOpenPathResult {
    if path.is_dir() {
        match mount_folder_root(cfg, path) {
            Ok(res) => match res.outcome.as_str() {
                "workspaceDir" => SystemOpenPathResult {
                    kind: "workspaceDir".to_string(),
                    root_id: None,
                    rel_path: res.rel_path,
                    message: None,
                    absorbed_file_roots: Vec::new(),
                },
                _ => SystemOpenPathResult {
                    kind: "externalFolder".to_string(),
                    root_id: res.root.map(|r| r.id),
                    rel_path: res.rel_path,
                    message: None,
                    absorbed_file_roots: res.absorbed_file_roots,
                },
            },
            Err(err) => SystemOpenPathResult {
                kind: "ignored".to_string(),
                root_id: None,
                rel_path: None,
                message: Some(err),
                absorbed_file_roots: Vec::new(),
            },
        }
    } else if path.is_file() {
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if !is_external_markdown_name(name) {
            return SystemOpenPathResult {
                kind: "ignored".to_string(),
                root_id: None,
                rel_path: None,
                message: Some(format!("不支持的文件格式：{name}")),
                absorbed_file_roots: Vec::new(),
            };
        }
        match mount_file_root(cfg, path) {
            Ok(res) => match res.outcome.as_str() {
                "workspaceDoc" => SystemOpenPathResult {
                    kind: "workspaceDoc".to_string(),
                    root_id: None,
                    rel_path: res.rel_path,
                    message: None,
                    absorbed_file_roots: Vec::new(),
                },
                _ => SystemOpenPathResult {
                    kind: "externalDoc".to_string(),
                    root_id: res.root.map(|r| r.id),
                    rel_path: res.rel_path,
                    message: None,
                    absorbed_file_roots: res.absorbed_file_roots,
                },
            },
            Err(err) => SystemOpenPathResult {
                kind: "ignored".to_string(),
                root_id: None,
                rel_path: None,
                message: Some(err),
                absorbed_file_roots: Vec::new(),
            },
        }
    } else {
        SystemOpenPathResult {
            kind: "ignored".to_string(),
            root_id: None,
            rel_path: None,
            message: Some(format!("找不到目标路径：{}", path.display())),
            absorbed_file_roots: Vec::new(),
        }
    }
}

/// 校验并返回受允许的位图图片 MIME 类型（与 Anchor 安全红线一致，严格拒绝 `.svg` 及非图片文件）
pub fn allowed_bitmap_mime_from_ext(ext: &str) -> Option<&'static str> {
    match ext.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "avif" => Some("image/avif"),
        _ => None,
    }
}

/// 将以 `~/` 开头的用户主目录路径展开为真实绝对路径（兼容 macOS/Linux `HOME` 与 Windows `USERPROFILE`）
pub fn expand_user_tilde_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if let Some(home_rest) = trimmed
        .strip_prefix("~/")
        .or_else(|| trimmed.strip_prefix("~\\"))
    {
        let home = std::env::var_os("HOME")
            .or_else(|| std::env::var_os("USERPROFILE"))
            .map(PathBuf::from)
            .ok_or_else(|| "无法解析用户主目录路径".to_string())?;
        return Ok(home.join(home_rest));
    }
    Ok(PathBuf::from(trimmed))
}

/// 解析外部文档中引用的图片路径（支持相对路径、`../`、`<含空格>`、`%20` 编码、绝对路径、`file://` 与 `~/`）
pub fn resolve_external_asset_path(
    root: &ResolvedDocRoot,
    doc_rel_path: &str,
    raw_src: &str,
) -> Result<(PathBuf, &'static str), String> {
    if !root.is_external() {
        return Err("仅外部知识库根支持通过该接口读取本地资源".to_string());
    }
    let trimmed = raw_src.trim();
    let unwrapped = if trimmed.starts_with('<') && trimmed.ends_with('>') && trimmed.len() >= 2 {
        &trimmed[1..trimmed.len() - 1]
    } else {
        trimmed
    };
    let no_frag = unwrapped
        .split('#')
        .next()
        .unwrap_or(unwrapped)
        .split('?')
        .next()
        .unwrap_or(unwrapped)
        .trim();
    if no_frag.is_empty() {
        return Err("图片路径为空".to_string());
    }
    if no_frag.to_lowercase().starts_with("http://")
        || no_frag.to_lowercase().starts_with("https://")
        || no_frag.to_lowercase().starts_with("data:")
    {
        return Err("仅支持读取本地图片资源".to_string());
    }

    let decoded = percent_decode_utf8(no_frag);
    let candidate = if let Some(rest) = decoded
        .strip_prefix("file:///")
        .or_else(|| decoded.strip_prefix("FILE:///"))
    {
        // Windows `file:///C:/...` 保留盘符；macOS/Linux `file:///Users/...` 补回前导 `/`
        if rest.len() >= 2 && rest.as_bytes()[1] == b':' {
            PathBuf::from(rest)
        } else {
            PathBuf::from(format!("/{rest}"))
        }
    } else if let Some(rest) = decoded
        .strip_prefix("file://")
        .or_else(|| decoded.strip_prefix("FILE://"))
    {
        PathBuf::from(rest)
    } else if decoded.starts_with("~/") || decoded.starts_with("~\\") {
        expand_user_tilde_path(&decoded)?
    } else {
        let direct = PathBuf::from(&decoded);
        if direct.is_absolute() {
            direct
        } else {
            let doc_full = crate::docs::resolve_doc_path_in_root(root, doc_rel_path)?.1;
            let doc_dir = doc_full
                .parent()
                .ok_or_else(|| "无法解析当前文档所在目录".to_string())?;
            let mut joined = doc_dir.to_path_buf();
            for seg in decoded.replace('\\', "/").split('/') {
                if seg.is_empty() || seg == "." {
                    continue;
                }
                if seg == ".." {
                    joined.pop();
                } else {
                    joined.push(seg);
                }
            }
            joined
        }
    };

    let canon = fs::canonicalize(&candidate).map_err(|_| "图片文件不存在或无法访问".to_string())?;
    let meta = fs::metadata(&canon).map_err(|_| "无法读取图片文件元信息".to_string())?;
    if !meta.is_file() {
        return Err("目标路径不是有效的图片文件".to_string());
    }
    if meta.len() as usize > MAX_EXTERNAL_ASSET_BYTES {
        return Err("图片大小超过 30 MB 限制".to_string());
    }
    let ext = canon.extension().and_then(|e| e.to_str()).unwrap_or("");
    let mime = allowed_bitmap_mime_from_ext(ext)
        .ok_or_else(|| format!("不支持读取该资源格式（已出于安全原因拦截）：.{ext}"))?;
    Ok((canon, mime))
}

/// 安全读取外部文档引用的本地图片二进制字节流与 MIME 类型
pub fn read_external_doc_asset(
    root: &ResolvedDocRoot,
    doc_rel_path: &str,
    raw_src: &str,
) -> Result<(Vec<u8>, &'static str), String> {
    let (canon, mime) = resolve_external_asset_path(root, doc_rel_path, raw_src)?;
    let bytes = fs::read(&canon).map_err(|e| format!("读取图片文件失败: {e}"))?;
    if bytes.len() > MAX_EXTERNAL_ASSET_BYTES {
        return Err("图片大小超过 30 MB 限制".to_string());
    }
    Ok((bytes, mime))
}

/// 提取文档去扩展名主干，用于按 Typora 规则构造 `<文档名>.assets` 目录名
pub fn doc_stem_for_assets(doc_file_name: &str) -> String {
    let lower = doc_file_name.to_lowercase();
    let stem = if lower.ends_with(".markdown") {
        &doc_file_name[..doc_file_name.len() - ".markdown".len()]
    } else if lower.ends_with(".md") {
        &doc_file_name[..doc_file_name.len() - ".md".len()]
    } else {
        doc_file_name
    };
    let clean = stem.trim();
    if clean.is_empty() {
        "document".to_string()
    } else {
        clean.to_string()
    }
}

/// 清洗外部资源文件名，保留可读性与空格并阻止路径注入字符
fn sanitize_asset_file_name(raw_name: &str) -> (String, String) {
    let normalized_name = raw_name.trim().replace('\\', "/");
    let base = normalized_name
        .rsplit('/')
        .next()
        .unwrap_or("")
        .trim();

    let (raw_stem, raw_ext) = match base.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() && !e.is_empty() => (s, e),
        _ => (base, "png"),
    };

    let clean_ext: String = raw_ext
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect::<String>()
        .to_lowercase();
    let ext = if clean_ext.is_empty() {
        "png".to_string()
    } else {
        clean_ext
    };

    let clean_stem: String = raw_stem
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

    if clean_stem.is_empty() || clean_stem.eq_ignore_ascii_case("image") {
        let ts = Local::now().format("%Y%m%d%H%M%S%3f").to_string();
        return (format!("image-{ts}"), ext);
    }
    (clean_stem, ext)
}

/// 将图片字节按 Typora 同名 `.assets/` 规则保存至外部文档同级目录，并返回标准相对路径
pub fn save_external_doc_asset_bytes(
    root: &ResolvedDocRoot,
    doc_rel_path: &str,
    file_name: &str,
    bytes: &[u8],
    tracker: &SelfWriteTracker,
) -> Result<String, String> {
    if !root.is_external() {
        return Err("仅外部知识库根使用 .assets 资源写入接口".to_string());
    }
    if bytes.is_empty() {
        return Err("图片数据为空".to_string());
    }
    if bytes.len() > MAX_EXTERNAL_ASSET_BYTES {
        return Err("图片大小超过 30 MB 限制".to_string());
    }
    let (_, doc_full) = crate::docs::resolve_doc_path_in_root(root, doc_rel_path)?;
    let doc_dir = doc_full
        .parent()
        .ok_or_else(|| "无法解析目标文档所在目录".to_string())?;
    let doc_name = doc_full
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "无法识别目标文档名".to_string())?;
    if !is_external_markdown_name(doc_name) {
        return Err("仅支持向 Markdown 文档写入图片资源".to_string());
    }

    let assets_folder_name = format!("{}.assets", doc_stem_for_assets(doc_name));
    let assets_dir = doc_dir.join(&assets_folder_name);
    fs::create_dir_all(&assets_dir).map_err(|e| format!("创建资源文件夹失败: {e}"))?;

    let (stem, ext) = sanitize_asset_file_name(file_name);
    let mut candidate_name = format!("{stem}.{ext}");
    let mut counter = 1usize;
    while assets_dir.join(&candidate_name).exists() {
        candidate_name = format!("{stem}-{counter}.{ext}");
        counter += 1;
    }

    let dest = assets_dir.join(&candidate_name);
    tracker.record(&dest);
    atomic_write_bytes(&dest, bytes)?;
    tracker.record(&dest);

    Ok(format!("{assets_folder_name}/{candidate_name}"))
}

/// 从本地文件路径复制图片至外部文档同名 `.assets/` 目录并返回相对路径（只复制、不删除源文件）
pub fn import_external_doc_asset_path(
    root: &ResolvedDocRoot,
    doc_rel_path: &str,
    src_path: &Path,
    tracker: &SelfWriteTracker,
) -> Result<String, String> {
    if !root.is_external() {
        return Err("仅外部知识库根使用 .assets 资源导入接口".to_string());
    }
    let canon_src = fs::canonicalize(src_path)
        .map_err(|_| format!("源图片文件不存在：{}", src_path.display()))?;
    let meta = fs::metadata(&canon_src).map_err(|e| format!("无法读取源文件信息: {e}"))?;
    if !meta.is_file() {
        return Err("所选路径不是有效文件".to_string());
    }
    if meta.len() as usize > MAX_EXTERNAL_ASSET_BYTES {
        return Err("图片大小超过 30 MB 限制".to_string());
    }
    let ext = canon_src.extension().and_then(|e| e.to_str()).unwrap_or("");
    if allowed_bitmap_mime_from_ext(ext).is_none() {
        return Err(format!("不支持的图片格式：.{ext}"));
    }

    let (_, doc_full) = crate::docs::resolve_doc_path_in_root(root, doc_rel_path)?;
    let doc_dir = doc_full
        .parent()
        .ok_or_else(|| "无法解析目标文档所在目录".to_string())?;
    let doc_name = doc_full
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "无法识别目标文档名".to_string())?;
    let assets_folder_name = format!("{}.assets", doc_stem_for_assets(doc_name));
    let assets_dir = doc_dir.join(&assets_folder_name);

    // 若源文件已直接位于本文档的 `.assets/` 目录内，无需重复拷贝
    if assets_dir.is_dir() {
        if let Some(rel) = relative_posix_if_inside(&canon_src, &assets_dir) {
            if !rel.is_empty() && !rel.contains('/') {
                return Ok(format!("{assets_folder_name}/{rel}"));
            }
        }
    }

    let bytes = fs::read(&canon_src).map_err(|e| format!("读取源图片失败: {e}"))?;
    let orig_name = canon_src
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("image.png");
    save_external_doc_asset_bytes(root, doc_rel_path, orig_name, &bytes, tracker)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn make_test_config(base: &Path) -> AppConfig {
        let local = base.join("Anchor");
        let git = base.join("Anchor-Git");
        fs::create_dir_all(local.join("docs")).unwrap();
        fs::create_dir_all(&git).unwrap();
        let mut cfg = AppConfig::default_with_dir(local.clone());
        cfg.local_data_dir = local.to_string_lossy().to_string();
        cfg.git_data_dir = git.to_string_lossy().to_string();
        cfg.data_dir = cfg.local_data_dir.clone();
        cfg
    }

    #[test]
    fn rejects_unmounted_root_and_workspace_overlaps() {
        let tmp = TempDir::new().unwrap();
        let mut cfg = make_test_config(tmp.path());

        // 未挂载的 rootId 必须拒绝
        assert!(resolve_doc_root(&cfg, Some("unknown-root")).is_err());
        // 不传 rootId 返回工作区
        assert!(!resolve_doc_root(&cfg, None).unwrap().is_external());

        // 本地模式目录、Git 模式目录及其上级目录均拒绝挂载
        let local_pb = PathBuf::from(&cfg.local_data_dir);
        let git_pb = PathBuf::from(&cfg.git_data_dir);
        assert!(mount_folder_root(&mut cfg, &local_pb).is_err());
        assert!(mount_folder_root(&mut cfg, &git_pb).is_err());
        assert!(mount_folder_root(&mut cfg, tmp.path()).is_err());

        // 工作区 docs/ 内部子目录直达工作区，不重复挂载为外部根
        let ws_sub = PathBuf::from(&cfg.local_data_dir).join("docs").join("子目录");
        fs::create_dir_all(&ws_sub).unwrap();
        let hit = mount_folder_root(&mut cfg, &ws_sub).unwrap();
        assert_eq!(hit.outcome, "workspaceDir");
        assert_eq!(hit.rel_path.as_deref(), Some("子目录"));
        assert!(cfg.doc_roots.is_empty());

        // 工作区 docs/ 内的 .markdown 拒绝，.md 直达工作区
        let ws_md = ws_sub.join("ok.md");
        let ws_markdown = ws_sub.join("bad.markdown");
        fs::write(&ws_md, "# ok").unwrap();
        fs::write(&ws_markdown, "# bad").unwrap();
        let ok_hit = mount_file_root(&mut cfg, &ws_md).unwrap();
        assert_eq!(ok_hit.outcome, "workspaceDoc");
        assert_eq!(ok_hit.rel_path.as_deref(), Some("子目录/ok.md"));
        assert!(mount_file_root(&mut cfg, &ws_markdown).is_err());
    }

    #[test]
    fn enforces_folder_overlap_and_absorbs_file_roots() {
        let tmp = TempDir::new().unwrap();
        let mut cfg = make_test_config(tmp.path());

        let proj = tmp.path().join("project");
        let sub = proj.join("docs");
        fs::create_dir_all(&sub).unwrap();
        let f1 = sub.join("a.md");
        fs::write(&f1, "# A").unwrap();

        // 先挂载单文件根
        let file_res = mount_file_root(&mut cfg, &f1).unwrap();
        assert_eq!(file_res.outcome, "mounted");
        let old_file_id = file_res.root.unwrap().id;

        // 挂载包含该单文件的父文件夹 → 自动并入单文件根
        let folder_res = mount_folder_root(&mut cfg, &proj).unwrap();
        assert_eq!(folder_res.outcome, "mounted");
        assert_eq!(cfg.doc_roots.len(), 1);
        assert_eq!(folder_res.absorbed_file_roots.len(), 1);
        assert_eq!(folder_res.absorbed_file_roots[0].old_root_id, old_file_id);
        assert_eq!(folder_res.absorbed_file_roots[0].new_rel_path, "docs/a.md");

        // 再挂载其子目录 → 直接定位已有根，不重复挂载
        let sub_res = mount_folder_root(&mut cfg, &sub).unwrap();
        assert_eq!(sub_res.outcome, "existing");
        assert_eq!(sub_res.rel_path.as_deref(), Some("docs"));
        assert_eq!(cfg.doc_roots.len(), 1);

        // 反向挂载包含已有文件夹根的上级目录 → 拒绝
        let outer = tmp.path().join("outer");
        let inner = outer.join("inner");
        fs::create_dir_all(&inner).unwrap();
        mount_folder_root(&mut cfg, &inner).unwrap();
        assert!(mount_folder_root(&mut cfg, &outer).is_err());
    }

    #[test]
    fn preserves_root_id_on_relocate() {
        let tmp = TempDir::new().unwrap();
        let mut cfg = make_test_config(tmp.path());

        let old_dir = tmp.path().join("old_notes");
        let new_dir = tmp.path().join("new_notes");
        fs::create_dir_all(&old_dir).unwrap();
        fs::create_dir_all(&new_dir).unwrap();

        let mounted = mount_folder_root(&mut cfg, &old_dir).unwrap();
        let root_id = mounted.root.unwrap().id;
        fs::remove_dir_all(&old_dir).unwrap();

        let relocated = relocate_doc_root(&mut cfg, &root_id, &new_dir).unwrap();
        assert_eq!(relocated.outcome, "relocated");
        assert_eq!(relocated.root.unwrap().id, root_id);
        assert!(resolve_doc_root(&cfg, Some(&root_id)).is_ok());
    }

    #[test]
    fn validates_asset_read_security_and_typora_naming_dedup() {
        let tmp = TempDir::new().unwrap();
        let mut cfg = make_test_config(tmp.path());
        let proj = tmp.path().join("repo");
        fs::create_dir_all(proj.join("guide")).unwrap();
        let doc = proj.join("guide").join("设计.md");
        fs::write(&doc, "# 设计").unwrap();

        let mounted = mount_folder_root(&mut cfg, &proj).unwrap();
        let root_id = mounted.root.unwrap().id;
        let resolved = resolve_doc_root(&cfg, Some(&root_id)).unwrap();
        let tracker = SelfWriteTracker::default();

        // 连续保存同名文件自动递增去重，不覆盖
        let png_bytes = [0x89u8, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        let p1 =
            save_external_doc_asset_bytes(&resolved, "guide/设计.md", "arch.png", &png_bytes, &tracker)
                .unwrap();
        let p2 =
            save_external_doc_asset_bytes(&resolved, "guide/设计.md", "arch.png", &png_bytes, &tracker)
                .unwrap();
        assert_eq!(p1, "设计.assets/arch.png");
        assert_eq!(p2, "设计.assets/arch-1.png");

        // 可正常读取刚写入的图片
        let (bytes, mime) = read_external_doc_asset(&resolved, "guide/设计.md", &p1).unwrap();
        assert_eq!(bytes, png_bytes);
        assert_eq!(mime, "image/png");

        // 根外位图可读，但根外非图片和 .svg 必须严格拒绝
        let out_dir = tmp.path().join("external_imgs");
        fs::create_dir_all(&out_dir).unwrap();
        let ext_png = out_dir.join("shot.png");
        let ext_svg = out_dir.join("xss.svg");
        let ext_txt = out_dir.join("secret.txt");
        fs::write(&ext_png, &png_bytes).unwrap();
        fs::write(&ext_svg, "<svg></svg>").unwrap();
        fs::write(&ext_txt, "secret").unwrap();

        assert!(read_external_doc_asset(
            &resolved,
            "guide/设计.md",
            &ext_png.to_string_lossy()
        )
        .is_ok());
        assert!(read_external_doc_asset(
            &resolved,
            "guide/设计.md",
            &ext_svg.to_string_lossy()
        )
        .is_err());
        assert!(read_external_doc_asset(
            &resolved,
            "guide/设计.md",
            &ext_txt.to_string_lossy()
        )
        .is_err());
    }

    #[test]
    fn classifies_system_open_paths() {
        let tmp = TempDir::new().unwrap();
        let mut cfg = make_test_config(tmp.path());

        let ext_dir = tmp.path().join("my-repo");
        fs::create_dir_all(&ext_dir).unwrap();
        let md = ext_dir.join("README.markdown");
        let rs = ext_dir.join("main.rs");
        fs::write(&md, "# Hi").unwrap();
        fs::write(&rs, "fn main() {}").unwrap();

        // 不支持的扩展名忽略
        let ignored = handle_system_open_path(&mut cfg, &rs);
        assert_eq!(ignored.kind, "ignored");

        // 打开单个 .markdown 挂载为单文件根
        let single = handle_system_open_path(&mut cfg, &md);
        assert_eq!(single.kind, "externalDoc");
        assert_eq!(single.rel_path.as_deref(), Some("README.markdown"));

        // 再打开其所在文件夹自动并入单文件根
        let folder = handle_system_open_path(&mut cfg, &ext_dir);
        assert_eq!(folder.kind, "externalFolder");
        assert_eq!(folder.absorbed_file_roots.len(), 1);
    }
}
