use crate::doc_roots::{is_external_markdown_name, normalize_path_for_compare, DocRootConfig};
use crate::docs::DOCS_DIR_NAME;
use crate::mobile_server::MobileServerState;
use crate::storage::SelfWriteTracker;
use notify::event::{CreateKind, ModifyKind, RemoveKind};
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

/// 防抖尾缘静默等待时长（毫秒）
const WATCH_DEBOUNCE_QUIET_MS: u64 = 450;
/// 防抖最长等待上限（毫秒），防止高频连续写入导致事件无限饥饿
const WATCH_DEBOUNCE_MAX_WAIT_MS: u64 = 1200;
/// 防抖线程轮询间隔（毫秒）
const WATCH_POLL_INTERVAL_MS: u64 = 120;

/// 纯内存词法规范化路径（零磁盘系统调用），用于文件监听热路径优先匹配与剔除忽略目录事件
fn lexical_normalize_for_compare(path: &Path) -> String {
    let mut cleaned = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::Prefix(p) => cleaned.push(p.as_os_str()),
            Component::RootDir => cleaned.push(comp.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                cleaned.pop();
            }
            Component::Normal(s) => cleaned.push(s),
        }
    }
    let mut raw = cleaned.to_string_lossy().to_string();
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

/// 规范化文件监听事件路径：目标已被删除或移走时优先规范化其父目录，避免符号链接祖先失配
fn normalize_event_path_for_compare(path: &Path) -> String {
    if path.exists() {
        return normalize_path_for_compare(path);
    }
    if let (Some(parent), Some(name)) = (path.parent(), path.file_name().and_then(|n| n.to_str())) {
        let parent_norm = normalize_path_for_compare(parent);
        let mut seg = name.to_string();
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            seg = seg.to_lowercase();
        }
        if parent_norm == "/" || parent_norm.ends_with('/') {
            return format!("{parent_norm}{seg}");
        }
        return format!("{parent_norm}/{seg}");
    }
    normalize_path_for_compare(path)
}

/// 在已规范化的 POSIX 路径键串上安全截取相对路径，绝不退回包含祖先段的完整绝对路径
fn relative_norm_if_inside<'a>(path_norm: &'a str, root_norm: &str) -> Option<&'a str> {
    if path_norm == root_norm {
        return Some("");
    }
    if root_norm == "/" {
        return path_norm.strip_prefix('/');
    }
    if root_norm.ends_with('/') {
        return path_norm.strip_prefix(root_norm);
    }
    let rest = path_norm.strip_prefix(root_norm)?;
    rest.strip_prefix('/')
}

/// 判断事件类型是否属于可能改变目录树结构的目录/改名/移除/全量重扫事件
fn is_dir_or_structure_event(kind: &EventKind) -> bool {
    matches!(
        kind,
        EventKind::Create(CreateKind::Folder)
            | EventKind::Remove(RemoveKind::Folder)
            | EventKind::Remove(RemoveKind::Any)
            | EventKind::Modify(ModifyKind::Name(_))
            | EventKind::Other
    )
}

/// 判断事件类型是否已明确为文件级事件（可免于调用 `path.is_dir()` 产生额外磁盘探测）
fn is_explicit_file_event(kind: &EventKind) -> bool {
    matches!(
        kind,
        EventKind::Create(CreateKind::File) | EventKind::Remove(RemoveKind::File)
    )
}

/// 判断防抖条目是否达到尾缘静默或最长等待上限，避免持续高频写入导致无限饥饿
fn is_debounce_ready(first_seen: Instant, last_seen: Instant) -> bool {
    last_seen.elapsed() >= Duration::from_millis(WATCH_DEBOUNCE_QUIET_MS)
        || first_seen.elapsed() >= Duration::from_millis(WATCH_DEBOUNCE_MAX_WAIT_MS)
}

pub struct WorkspaceWatcher {
    _watcher: RecommendedWatcher,
    stop_tx: mpsc::Sender<()>,
}

impl Drop for WorkspaceWatcher {
    fn drop(&mut self) {
        let _ = self.stop_tx.send(());
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WatchKind {
    JsonShard,
    DocsTree,
}

/// 分类工作区目录内的文件系统变更事件（优先纯内存词法匹配，未命中再回退 `canonicalize` 解析符号链接）
fn classify_watch_path(root_norm: &str, path: &Path, kind: &EventKind) -> Option<WatchKind> {
    let lexical_norm = lexical_normalize_for_compare(path);
    let fallback_norm: String;
    let rel_norm = if let Some(rel) = relative_norm_if_inside(&lexical_norm, root_norm) {
        rel
    } else {
        fallback_norm = normalize_event_path_for_compare(path);
        relative_norm_if_inside(&fallback_norm, root_norm)?
    };
    let mut segs = rel_norm.split('/').filter(|s| !s.is_empty());
    let first = segs.next()?;

    if first == ".snapshots" || first == "reports" || first.starts_with('.') {
        return None;
    }

    // Check remaining components for hidden dirs/files
    for seg in segs {
        if seg.starts_with('.') {
            return None;
        }
    }

    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    let lower_name = name.to_lowercase();
    if lower_name.ends_with(".tmp") || lower_name.ends_with(".bak") {
        return None;
    }

    if first == DOCS_DIR_NAME {
        // Watch .md / .pdf files and directory create/rename/remove inside docs/
        if lower_name.ends_with(".md")
            || lower_name.ends_with(".pdf")
            || !name.contains('.')
            || is_dir_or_structure_event(kind)
            || (!is_explicit_file_event(kind) && path.is_dir())
        {
            return Some(WatchKind::DocsTree);
        }
        return None;
    }

    if lower_name.ends_with(".json") {
        return Some(WatchKind::JsonShard);
    }

    None
}

/// 启动当前工作区文件监听器（含尾缘防抖与最长等待上限，防止高频写入饥饿）
pub fn start_watcher(
    app: AppHandle,
    data_dir: PathBuf,
    tracker: SelfWriteTracker,
) -> Result<WorkspaceWatcher, String> {
    let _ = std::fs::create_dir_all(&data_dir);
    let root_norm_for_cb = normalize_path_for_compare(&data_dir);
    let (evt_tx, evt_rx) = mpsc::channel::<WatchKind>();
    let (stop_tx, stop_rx) = mpsc::channel::<()>();

    let mut watcher = notify::recommended_watcher(move |res: Result<Event, notify::Error>| {
        if let Ok(event) = res {
            if matches!(event.kind, EventKind::Access(_)) {
                return;
            }
            let mut saw_json = false;
            let mut saw_docs = false;
            for p in &event.paths {
                if tracker.is_recent_self_write(p) {
                    continue;
                }
                match classify_watch_path(&root_norm_for_cb, p, &event.kind) {
                    Some(WatchKind::JsonShard) => saw_json = true,
                    Some(WatchKind::DocsTree) => saw_docs = true,
                    None => {}
                }
            }
            if saw_json {
                let _ = evt_tx.send(WatchKind::JsonShard);
            }
            if saw_docs {
                let _ = evt_tx.send(WatchKind::DocsTree);
            }
        }
    })
    .map_err(|e| format!("Failed to initialize file watcher: {e}"))?;

    watcher
        .watch(&data_dir, RecursiveMode::Recursive)
        .map_err(|e| format!("Failed to watch directory {}: {e}", data_dir.display()))?;

    thread::spawn(move || {
        let mut pending_json: Option<(Instant, Instant)> = None;
        let mut pending_docs: Option<(Instant, Instant)> = None;
        loop {
            if stop_rx.try_recv().is_ok() {
                break;
            }
            match evt_rx.recv_timeout(Duration::from_millis(WATCH_POLL_INTERVAL_MS)) {
                Ok(WatchKind::JsonShard) => {
                    let now = Instant::now();
                    pending_json = Some(match pending_json {
                        Some((first, _)) => (first, now),
                        None => (now, now),
                    });
                }
                Ok(WatchKind::DocsTree) => {
                    let now = Instant::now();
                    pending_docs = Some(match pending_docs {
                        Some((first, _)) => (first, now),
                        None => (now, now),
                    });
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
            // 每轮循环均检查到期项，避免持续事件阻塞超时分支触发饥饿
            if let Some((first, last)) = pending_json {
                if is_debounce_ready(first, last) {
                    pending_json = None;
                    let _ = app.emit("workspace://external-change", ());
                    if let Some(mobile) = app.try_state::<MobileServerState>() {
                        mobile.broadcast_external_change("workspace");
                    }
                }
            }
            if let Some((first, last)) = pending_docs {
                if is_debounce_ready(first, last) {
                    pending_docs = None;
                    let _ = app.emit("workspace://docs-external-change", ());
                    if let Some(mobile) = app.try_state::<MobileServerState>() {
                        mobile.broadcast_external_change("docs");
                    }
                }
            }
        }
    });

    Ok(WorkspaceWatcher {
        _watcher: watcher,
        stop_tx,
    })
}

pub struct WatcherState(pub Arc<Mutex<Option<WorkspaceWatcher>>>);

/// 单个受监听外部根的运行时描述
#[derive(Debug, Clone)]
struct WatchedExternalEntry {
    id: String,
    /// 文件夹根为规范化根目录键串；单文件根为其父目录规范化键串
    watch_dir_norm: String,
    /// 单文件根限定仅关注该文件名（小写比对）
    only_file_name_lower: Option<String>,
}

/// 外部挂载根事件分类过滤（热路径优先零系统调用词法匹配，仅未命中时回退规范化，并保留含点号目录的改名/删除事件）
fn match_external_watch_roots(
    roots: &[WatchedExternalEntry],
    path: &Path,
    kind: &EventKind,
) -> Vec<String> {
    let mut hit_ids: Vec<String> = Vec::new();
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    let lower_name = name.to_lowercase();
    if lower_name.ends_with(".tmp") || lower_name.ends_with(".bak") {
        return hit_ids;
    }
    // 优先使用零系统调用的纯词法路径匹配；仅在符号链接等导致全部词法未命中时再调用 canonicalize
    let lexical_norm = lexical_normalize_for_compare(path);
    let fallback_norm: String;
    let path_norm: &str = if roots
        .iter()
        .any(|entry| relative_norm_if_inside(&lexical_norm, &entry.watch_dir_norm).is_some())
    {
        &lexical_norm
    } else {
        fallback_norm = normalize_event_path_for_compare(path);
        &fallback_norm
    };

    let is_supported_file = is_external_markdown_name(&lower_name) || lower_name.ends_with(".pdf");
    let is_struct_or_no_dot = !name.contains('.') || is_dir_or_structure_event(kind);
    let skip_is_dir_probe = is_explicit_file_event(kind);
    let mut cached_is_dir: Option<bool> = None;

    for entry in roots {
        let Some(rel_norm) = relative_norm_if_inside(path_norm, &entry.watch_dir_norm) else {
            continue;
        };

        if let Some(ref target_lower) = entry.only_file_name_lower {
            // 单文件根仅响应所在目录直属目标文件变更
            if !rel_norm.contains('/') && rel_norm == *target_lower {
                hit_ids.push(entry.id.clone());
            }
            continue;
        }

        // 根目录本身触发事件（例如系统合并重扫）直接通知刷新
        if rel_norm.is_empty() {
            hit_ids.push(entry.id.clone());
            continue;
        }

        // 文件夹根：仅检查根内部相对路径段，绝不误检上级祖先目录
        let mut ignored = false;
        for seg in rel_norm.split('/').filter(|s| !s.is_empty()) {
            if seg.starts_with('.')
                || seg.ends_with(".assets")
                || matches!(
                    seg,
                    "node_modules" | "target" | "dist" | "build" | "__pycache__"
                )
            {
                ignored = true;
                break;
            }
        }
        if ignored {
            continue;
        }

        let matched = if is_supported_file || is_struct_or_no_dot {
            true
        } else if skip_is_dir_probe {
            false
        } else {
            *cached_is_dir.get_or_insert_with(|| path.is_dir())
        };
        if matched {
            hit_ids.push(entry.id.clone());
        }
    }
    hit_ids
}

struct ExternalWatcherInner {
    watcher: RecommendedWatcher,
    /// 每个已监听物理目录的引用计数（解决多个单文件根同父目录共享监听问题）
    watched_dirs: HashMap<PathBuf, (RecursiveMode, usize)>,
}

/// 独立于工作区 `WorkspaceWatcher` 的外部根监听器（切工作区不丢失、绝不广播移动端）
pub struct ExternalRootsWatcher {
    inner: Mutex<ExternalWatcherInner>,
    /// 以不可变共享快照存放受监听外部根列表，事件热路径仅需克隆原子指针，避免深拷贝 `Vec`
    roots_snapshot: Arc<Mutex<Arc<Vec<WatchedExternalEntry>>>>,
    stop_tx: mpsc::Sender<()>,
}

impl Drop for ExternalRootsWatcher {
    fn drop(&mut self) {
        let _ = self.stop_tx.send(());
    }
}

impl ExternalRootsWatcher {
    /// 启动外部根独立文件监听器并同步初始挂载列表
    pub fn start(
        app: AppHandle,
        initial_roots: &[DocRootConfig],
        tracker: SelfWriteTracker,
    ) -> Result<Self, String> {
        let roots_snapshot: Arc<Mutex<Arc<Vec<WatchedExternalEntry>>>> =
            Arc::new(Mutex::new(Arc::new(Vec::new())));
        let roots_for_cb = roots_snapshot.clone();
        let (evt_tx, evt_rx) = mpsc::channel::<String>();
        let (stop_tx, stop_rx) = mpsc::channel::<()>();

        let watcher = notify::recommended_watcher(move |res: Result<Event, notify::Error>| {
            if let Ok(event) = res {
                if matches!(event.kind, EventKind::Access(_)) {
                    return;
                }
                let snapshot = {
                    let guard = roots_for_cb.lock().unwrap_or_else(|e| e.into_inner());
                    Arc::clone(&guard)
                };
                if snapshot.is_empty() {
                    return;
                }
                let mut touched: HashSet<String> = HashSet::new();
                for p in &event.paths {
                    if tracker.is_recent_self_write(p) {
                        continue;
                    }
                    for rid in match_external_watch_roots(&snapshot, p, &event.kind) {
                        touched.insert(rid);
                    }
                }
                for rid in touched {
                    let _ = evt_tx.send(rid);
                }
            }
        })
        .map_err(|e| format!("Failed to initialize external roots watcher: {e}"))?;

        thread::spawn(move || {
            let mut pending: HashMap<String, (Instant, Instant)> = HashMap::new();
            loop {
                if stop_rx.try_recv().is_ok() {
                    break;
                }
                match evt_rx.recv_timeout(Duration::from_millis(WATCH_POLL_INTERVAL_MS)) {
                    Ok(root_id) => {
                        let now = Instant::now();
                        pending
                            .entry(root_id)
                            .and_modify(|(_, last)| *last = now)
                            .or_insert((now, now));
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                }
                // 每轮循环检查达到尾缘静默或最长等待上限的外部根，消除跨根或高频写入饥饿
                let ready: Vec<String> = pending
                    .iter()
                    .filter(|(_, (first, last))| is_debounce_ready(*first, *last))
                    .map(|(id, _)| id.clone())
                    .collect();
                for rid in ready {
                    pending.remove(&rid);
                    // 仅通知桌面端知识库热刷新，绝不向移动端广播外部根变更
                    let _ = app.emit("docs://external-root-change", rid);
                }
            }
        });

        let instance = Self {
            inner: Mutex::new(ExternalWatcherInner {
                watcher,
                watched_dirs: HashMap::new(),
            }),
            roots_snapshot,
            stop_tx,
        };
        instance.sync_roots(initial_roots);
        Ok(instance)
    }

    /// 幂等同步当前已挂载的外部根集合到文件监听内核
    pub fn sync_roots(&self, configs: &[DocRootConfig]) {
        let mut next_entries: Vec<WatchedExternalEntry> = Vec::new();
        let mut desired_dirs: HashMap<PathBuf, (RecursiveMode, usize)> = HashMap::new();

        for cfg in configs {
            let pb = PathBuf::from(&cfg.path);
            if cfg.kind == "file" {
                let Some(parent) = pb.parent() else {
                    continue;
                };
                if !parent.is_dir() {
                    continue;
                }
                let Some(fname) = pb.file_name().and_then(|n| n.to_str()) else {
                    continue;
                };
                let canon_dir = std::fs::canonicalize(parent).unwrap_or_else(|_| parent.to_path_buf());
                let dir_norm = lexical_normalize_for_compare(&canon_dir);
                next_entries.push(WatchedExternalEntry {
                    id: cfg.id.clone(),
                    watch_dir_norm: dir_norm,
                    only_file_name_lower: Some(fname.to_lowercase()),
                });
                desired_dirs
                    .entry(canon_dir)
                    .and_modify(|(_, count)| *count += 1)
                    .or_insert((RecursiveMode::NonRecursive, 1));
            } else {
                if !pb.is_dir() {
                    continue;
                }
                let canon_dir = std::fs::canonicalize(&pb).unwrap_or(pb);
                let dir_norm = lexical_normalize_for_compare(&canon_dir);
                next_entries.push(WatchedExternalEntry {
                    id: cfg.id.clone(),
                    watch_dir_norm: dir_norm,
                    only_file_name_lower: None,
                });
                desired_dirs
                    .entry(canon_dir)
                    .and_modify(|(mode, count)| {
                        *mode = RecursiveMode::Recursive;
                        *count += 1;
                    })
                    .or_insert((RecursiveMode::Recursive, 1));
            }
        }

        if let Ok(mut snap) = self.roots_snapshot.lock() {
            *snap = Arc::new(next_entries);
        }

        if let Ok(mut inner) = self.inner.lock() {
            // 先移除不再需要的监听目录（或递归模式降级需重建的目录）
            let to_remove: Vec<PathBuf> = inner
                .watched_dirs
                .iter()
                .filter(|(dir, (old_mode, _))| match desired_dirs.get(*dir) {
                    None => true,
                    Some((new_mode, _)) => old_mode != new_mode,
                })
                .map(|(dir, _)| dir.clone())
                .collect();
            for dir in to_remove {
                let _ = inner.watcher.unwatch(&dir);
                inner.watched_dirs.remove(&dir);
            }

            // 再新增尚未监听的目录
            for (dir, (mode, count)) in desired_dirs {
                if let Some(existing) = inner.watched_dirs.get_mut(&dir) {
                    existing.1 = count;
                } else {
                    match inner.watcher.watch(&dir, mode) {
                        Ok(()) => {
                            inner.watched_dirs.insert(dir, (mode, count));
                        }
                        Err(err) => {
                            eprintln!(
                                "[Anchor] Failed to watch external root {}: {err}",
                                dir.display()
                            );
                        }
                    }
                }
            }
        }
    }
}

/// 外部根监听器托管状态句柄
pub struct ExternalWatcherState(pub Arc<Mutex<Option<ExternalRootsWatcher>>>);
