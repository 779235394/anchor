use crate::doc_roots::{is_external_markdown_name, normalize_path_for_compare, DocRootConfig};
use crate::docs::DOCS_DIR_NAME;
use crate::mobile_server::MobileServerState;
use crate::storage::SelfWriteTracker;
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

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

fn classify_watch_path(root: &Path, path: &Path) -> Option<WatchKind> {
    let rel = path.strip_prefix(root).unwrap_or(path);
    let mut comps = rel.components();
    let first = comps
        .next()
        .map(|c| c.as_os_str().to_string_lossy().to_string())?;

    if first == ".snapshots" || first == "reports" || first.starts_with('.') {
        return None;
    }

    // Check remaining components for hidden dirs/files
    for comp in comps {
        let s = comp.as_os_str().to_string_lossy();
        if s.starts_with('.') {
            return None;
        }
    }

    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    if name.ends_with(".tmp") || name.ends_with(".bak") {
        return None;
    }

    if first == DOCS_DIR_NAME {
        // Watch .md files and directory create/rename/remove inside docs/
        if name.to_lowercase().ends_with(".md") || path.is_dir() || !name.contains('.') {
            return Some(WatchKind::DocsTree);
        }
        return None;
    }

    if name.ends_with(".json") {
        return Some(WatchKind::JsonShard);
    }

    None
}

pub fn start_watcher(
    app: AppHandle,
    data_dir: PathBuf,
    tracker: SelfWriteTracker,
) -> Result<WorkspaceWatcher, String> {
    let _ = std::fs::create_dir_all(&data_dir);
    let root_for_cb = data_dir.clone();
    let (evt_tx, evt_rx) = mpsc::channel::<WatchKind>();
    let (stop_tx, stop_rx) = mpsc::channel::<()>();

    let mut watcher = notify::recommended_watcher(move |res: Result<Event, notify::Error>| {
        if let Ok(event) = res {
            let mut saw_json = false;
            let mut saw_docs = false;
            for p in &event.paths {
                if tracker.is_recent_self_write(p) {
                    continue;
                }
                match classify_watch_path(&root_for_cb, p) {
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
        let mut pending_json: Option<Instant> = None;
        let mut pending_docs: Option<Instant> = None;
        loop {
            if stop_rx.try_recv().is_ok() {
                break;
            }
            match evt_rx.recv_timeout(Duration::from_millis(150)) {
                Ok(WatchKind::JsonShard) => {
                    pending_json = Some(Instant::now());
                }
                Ok(WatchKind::DocsTree) => {
                    pending_docs = Some(Instant::now());
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if let Some(ts) = pending_json {
                        if ts.elapsed() >= Duration::from_millis(500) {
                            pending_json = None;
                            let _ = app.emit("workspace://external-change", ());
                            if let Some(mobile) = app.try_state::<MobileServerState>() {
                                mobile.broadcast_external_change("workspace");
                            }
                        }
                    }
                    if let Some(ts) = pending_docs {
                        if ts.elapsed() >= Duration::from_millis(500) {
                            pending_docs = None;
                            let _ = app.emit("workspace://docs-external-change", ());
                            if let Some(mobile) = app.try_state::<MobileServerState>() {
                                mobile.broadcast_external_change("docs");
                            }
                        }
                    }
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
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
    /// 文件夹根为根目录本身；单文件根为其父目录
    watch_dir: PathBuf,
    watch_dir_norm: String,
    /// 单文件根限定仅关注该文件名（小写比对）
    only_file_name_lower: Option<String>,
}

/// 外部挂载根事件分类过滤（严格跳过构建产物、隐藏目录与 `.assets` 资源文件夹，仅响应支持的文档或目录变更）
fn match_external_watch_roots(
    roots: &[WatchedExternalEntry],
    path: &Path,
) -> Vec<String> {
    let mut hit_ids: Vec<String> = Vec::new();
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    if name.ends_with(".tmp") || name.ends_with(".bak") {
        return hit_ids;
    }
    let path_norm = normalize_path_for_compare(path);

    for entry in roots {
        let is_inside = if entry.watch_dir_norm == "/" {
            path_norm.starts_with('/')
        } else {
            path_norm == entry.watch_dir_norm
                || path_norm.starts_with(&format!("{}/", entry.watch_dir_norm))
        };
        if !is_inside {
            continue;
        }

        if let Some(ref target_lower) = entry.only_file_name_lower {
            // 单文件根仅响应所在目录直属目标文件变更
            if path.parent().map(normalize_path_for_compare).as_deref()
                == Some(entry.watch_dir_norm.as_str())
                && name.to_lowercase() == *target_lower
            {
                hit_ids.push(entry.id.clone());
            }
            continue;
        }

        // 文件夹根：过滤隐藏项、常见代码构建目录与 `.assets` 目录
        let rel = path.strip_prefix(&entry.watch_dir).unwrap_or(path);
        let mut ignored = false;
        for comp in rel.components() {
            let seg = comp.as_os_str().to_string_lossy();
            let lower = seg.to_lowercase();
            if seg.starts_with('.')
                || lower.ends_with(".assets")
                || matches!(
                    seg.as_ref(),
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

        let lower_name = name.to_lowercase();
        let is_supported_file = is_external_markdown_name(&lower_name) || lower_name.ends_with(".pdf");
        if is_supported_file || path.is_dir() || !name.contains('.') {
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
    roots_snapshot: Arc<Mutex<Vec<WatchedExternalEntry>>>,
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
        let roots_snapshot: Arc<Mutex<Vec<WatchedExternalEntry>>> = Arc::new(Mutex::new(Vec::new()));
        let roots_for_cb = roots_snapshot.clone();
        let (evt_tx, evt_rx) = mpsc::channel::<String>();
        let (stop_tx, stop_rx) = mpsc::channel::<()>();

        let watcher = notify::recommended_watcher(move |res: Result<Event, notify::Error>| {
            if let Ok(event) = res {
                let snapshot = roots_for_cb
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .clone();
                if snapshot.is_empty() {
                    return;
                }
                let mut touched: HashSet<String> = HashSet::new();
                for p in &event.paths {
                    if tracker.is_recent_self_write(p) {
                        continue;
                    }
                    for rid in match_external_watch_roots(&snapshot, p) {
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
            let mut pending: HashMap<String, Instant> = HashMap::new();
            loop {
                if stop_rx.try_recv().is_ok() {
                    break;
                }
                match evt_rx.recv_timeout(Duration::from_millis(150)) {
                    Ok(root_id) => {
                        pending.insert(root_id, Instant::now());
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        let ready: Vec<String> = pending
                            .iter()
                            .filter(|(_, ts)| ts.elapsed() >= Duration::from_millis(500))
                            .map(|(id, _)| id.clone())
                            .collect();
                        for rid in ready {
                            pending.remove(&rid);
                            // 仅通知桌面端知识库热刷新，绝不向移动端广播外部根变更
                            let _ = app.emit("docs://external-root-change", rid);
                        }
                    }
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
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
                let dir_norm = normalize_path_for_compare(&canon_dir);
                next_entries.push(WatchedExternalEntry {
                    id: cfg.id.clone(),
                    watch_dir: canon_dir.clone(),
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
                let dir_norm = normalize_path_for_compare(&canon_dir);
                next_entries.push(WatchedExternalEntry {
                    id: cfg.id.clone(),
                    watch_dir: canon_dir.clone(),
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
            *snap = next_entries;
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
                } else if inner.watcher.watch(&dir, mode).is_ok() {
                    inner.watched_dirs.insert(dir, (mode, count));
                }
            }
        }
    }
}

/// 外部根监听器托管状态句柄
pub struct ExternalWatcherState(pub Arc<Mutex<Option<ExternalRootsWatcher>>>);
