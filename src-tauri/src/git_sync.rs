use crate::storage::{
    atomic_write_text, load_workspace, SelfWriteTracker, WorkspaceBundle,
};
use chrono::Local;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const DATA_GITIGNORE: &str = "# Anchor local-only artifacts (never sync)\n.snapshots/\n*.tmp\n*.corrupted.*.bak\n.DS_Store\nThumbs.db\n";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitAuth {
    #[serde(default)]
    pub mode: String, // "system" | "https_token"
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub token: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitInfo {
    pub hash: String,
    pub message: String,
    pub date: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    pub git_available: bool,
    pub git_version: String,
    pub is_repo: bool,
    pub remote_url: String,
    pub branch: String,
    /// 当前仓库是否处于分离头指针（detached HEAD）状态，与可执行分支名严格隔离
    #[serde(default)]
    pub is_detached: bool,
    pub dirty_count: usize,
    pub ahead: usize,
    pub behind: usize,
    pub recent_commits: Vec<GitCommitInfo>,
}

/// 判断字符串是否为合法的可执行 Git 分支名（屏蔽空串、前导短横线、空白、控制字符、非法引用格式及分离头指针展示文案）
pub fn is_valid_git_branch_name(branch: &str) -> bool {
    let trimmed = branch.trim();
    if trimmed.is_empty()
        || trimmed == "(detached)"
        || trimmed.eq_ignore_ascii_case("HEAD")
        || trimmed.starts_with("HEAD ")
        || trimmed.starts_with('-')
        || trimmed.starts_with('/')
        || trimmed.ends_with('/')
        || trimmed.ends_with('.')
        || trimmed.contains("//")
        || trimmed.contains("..")
        || trimmed.contains("@{")
    {
        return false;
    }
    if trimmed.chars().any(|c| {
        c.is_whitespace()
            || c.is_control()
            || matches!(c, '~' | '^' | ':' | '?' | '*' | '[' | '\\')
    }) {
        return false;
    }
    for seg in trimmed.split('/') {
        if seg.is_empty() || seg.starts_with('.') || seg.ends_with(".lock") {
            return false;
        }
    }
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitConnectionResult {
    pub ok: bool,
    pub default_branch: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitPullResult {
    pub outcome: String, // "up_to_date" | "updated" | "empty_remote" | "semantic_merge"
    pub had_conflict: bool,
    pub local_bundle: Option<WorkspaceBundle>,
    pub remote_bundle: Option<WorkspaceBundle>,
    /// 同步变基冲突时为两端分叉的本地文档生成的冲突副本相对路径列表
    #[serde(default)]
    pub conflict_doc_copies: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitPushResult {
    pub committed: bool,
    pub pushed: bool,
    pub status: GitStatus,
}

struct AskPassGuard {
    script_path: Option<PathBuf>,
}

impl AskPassGuard {
    fn create(auth: &GitAuth) -> Result<Self, String> {
        if auth.mode != "https_token" || auth.token.trim().is_empty() {
            return Ok(Self { script_path: None });
        }
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let pid = std::process::id();

        #[cfg(target_os = "windows")]
        let (path, content) = (
            std::env::temp_dir().join(format!("anchor-askpass-{pid}-{nanos}.cmd")),
            // 严禁在 EnableDelayedExpansion 下把 !VAR! 放到管道 `|` 左侧（子 cmd 默认关闭延迟展开会导致 !ANCHOR_PROMPT! 按字面输出）；
            // 改用纯内置子串替换检测 username，既无子进程开销又免疫 & | % ^ ! < > " 等所有特殊字符
            "@echo off\r\nsetlocal DisableDelayedExpansion\r\nset \"ANCHOR_PROMPT=%~1\"\r\nsetlocal EnableDelayedExpansion\r\nset \"ANCHOR_PROMPT=!ANCHOR_PROMPT:\"=!\"\r\nif /i not \"!ANCHOR_PROMPT:username=!\"==\"!ANCHOR_PROMPT!\" (\r\n  echo(!ANCHOR_GIT_USER!\r\n) else (\r\n  echo(!ANCHOR_GIT_TOKEN!\r\n)\r\n"
                .to_string(),
        );

        #[cfg(not(target_os = "windows"))]
        let (path, content) = (
            std::env::temp_dir().join(format!("anchor-askpass-{pid}-{nanos}.sh")),
            "#!/bin/sh\ncase \"$1\" in\n  *[Uu]sername*) printf '%s\\n' \"$ANCHOR_GIT_USER\" ;;\n  *) printf '%s\\n' \"$ANCHOR_GIT_TOKEN\" ;;\nesac\n"
                .to_string(),
        );

        fs::write(&path, content)
            .map_err(|e| format!("Failed to create temporary git askpass script: {e}"))?;

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o700));
        }

        Ok(Self {
            script_path: Some(path),
        })
    }
}

impl Drop for AskPassGuard {
    fn drop(&mut self) {
        if let Some(p) = &self.script_path {
            let _ = fs::remove_file(p);
        }
    }
}

/// Process-wide cache of discovered `(git_binary, git_version)` so repeated `run_git`
/// and `get_git_status` calls don't spawn redundant `git --version` subprocesses.
static CACHED_GIT_INFO: Mutex<Option<(PathBuf, String)>> = Mutex::new(None);

/// Serializes `git` subprocess execution across threads so macOS TCC never receives
/// overlapping concurrent folder-access prompts from parallel `git` processes.
static GIT_CMD_LOCK: Mutex<()> = Mutex::new(());

fn probe_git_version(bin: &Path) -> Option<String> {
    let mut cmd = Command::new(bin);
    cmd.arg("--version");
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

fn resolve_git_binary_and_version() -> Option<(PathBuf, String)> {
    {
        let guard = CACHED_GIT_INFO.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((ref path, ref ver)) = *guard {
            if path.as_os_str() == "git" || path.is_file() {
                return Some((path.clone(), ver.clone()));
            }
        }
    }

    let candidates: Vec<PathBuf> = {
        #[cfg(target_os = "macos")]
        {
            vec![
                PathBuf::from("/opt/homebrew/bin/git"),
                PathBuf::from("/usr/local/bin/git"),
                PathBuf::from("/usr/bin/git"),
                PathBuf::from("git"),
            ]
        }
        #[cfg(target_os = "windows")]
        {
            vec![
                PathBuf::from("git"),
                PathBuf::from(r"C:\Program Files\Git\cmd\git.exe"),
                PathBuf::from(r"C:\Program Files (x86)\Git\cmd\git.exe"),
            ]
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            vec![PathBuf::from("/usr/bin/git"), PathBuf::from("git")]
        }
    };

    for bin in candidates {
        if let Some(version) = probe_git_version(&bin) {
            let mut guard = CACHED_GIT_INFO.lock().unwrap_or_else(|e| e.into_inner());
            *guard = Some((bin.clone(), version.clone()));
            return Some((bin, version));
        }
    }
    None
}

pub fn find_git_binary() -> Option<PathBuf> {
    resolve_git_binary_and_version().map(|(bin, _)| bin)
}

fn sanitize_error(raw: &str, token: &str) -> String {
    let trimmed = raw.trim();
    if token.trim().is_empty() {
        return trimmed.to_string();
    }
    trimmed.replace(token.trim(), "***")
}

/// 根据 Git 子命令类型确定执行超时时间（网络命令 60 秒，本地命令 15 秒）
fn git_timeout_for_args(args: &[&str]) -> Duration {
    let is_network = args.iter().any(|arg| {
        matches!(
            *arg,
            "fetch" | "pull" | "push" | "clone" | "ls-remote" | "remote"
        )
    });
    if is_network {
        Duration::from_secs(60)
    } else {
        Duration::from_secs(15)
    }
}

/// 执行 Git 子进程并返回原始标准输出字节（内置超时强杀，防止 `GIT_CMD_LOCK` 永久死锁）
fn run_git_raw(
    cwd: Option<&Path>,
    args: &[&str],
    auth: Option<&GitAuth>,
) -> Result<Vec<u8>, String> {
    let bin = find_git_binary()
        .ok_or_else(|| "未检测到本机 Git，请先安装 Git（macOS: xcode-select --install，Windows: git-scm.com）".to_string())?;

    let default_auth = GitAuth::default();
    let effective_auth = auth.unwrap_or(&default_auth);
    let askpass = AskPassGuard::create(effective_auth)?;

    let mut cmd = Command::new(&bin);
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    cmd.args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    if let Some(script) = &askpass.script_path {
        let user = if effective_auth.username.trim().is_empty() {
            "oauth2"
        } else {
            effective_auth.username.trim()
        };
        cmd.env("GIT_ASKPASS", script)
            .env("ANCHOR_GIT_USER", user)
            .env("ANCHOR_GIT_TOKEN", effective_auth.token.trim());
    }

    let timeout = git_timeout_for_args(args);
    let _git_guard = GIT_CMD_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to execute git {:?}: {e}", args))?;

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let stdout_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut out) = stdout_pipe {
            let _ = out.read_to_end(&mut buf);
        }
        buf
    });
    let stderr_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut err) = stderr_pipe {
            let _ = err.read_to_end(&mut buf);
        }
        buf
    });

    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if start.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    // 超时分支直接分离管道读线程，避免被孙进程（如 git-remote-https/ssh）占住管道导致持锁永久阻塞
                    drop(stdout_handle);
                    drop(stderr_handle);
                    return Err(format!(
                        "Git 命令超时（>{} 秒）：请检查网络连接或仓库权限后重试",
                        timeout.as_secs()
                    ));
                }
                thread::sleep(Duration::from_millis(25));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                drop(stdout_handle);
                drop(stderr_handle);
                return Err(format!("Failed while waiting for git {:?}: {e}", args));
            }
        }
    };

    let stdout_bytes = stdout_handle.join().unwrap_or_default();
    let stderr_bytes = stderr_handle.join().unwrap_or_default();

    if status.success() {
        Ok(stdout_bytes)
    } else {
        let stderr = String::from_utf8_lossy(&stderr_bytes);
        let stdout = String::from_utf8_lossy(&stdout_bytes);
        let combined = if stderr.trim().is_empty() {
            stdout.to_string()
        } else {
            stderr.to_string()
        };
        Err(sanitize_error(&combined, &effective_auth.token))
    }
}

/// 执行 Git 子进程并返回 UTF-8 文本输出
fn run_git(cwd: Option<&Path>, args: &[&str], auth: Option<&GitAuth>) -> Result<String, String> {
    let bytes = run_git_raw(cwd, args, auth)?;
    Ok(String::from_utf8_lossy(&bytes).to_string())
}

pub fn ensure_data_gitignore(data_dir: &Path) -> Result<(), String> {
    let gi_path = data_dir.join(".gitignore");
    if gi_path.is_file() {
        let existing = fs::read_to_string(&gi_path).unwrap_or_default();
        if existing.contains(".snapshots/") && existing.contains("*.tmp") {
            return Ok(());
        }
        let merged = format!("{}\n{}", existing.trim_end(), DATA_GITIGNORE);
        return atomic_write_text(&gi_path, &merged);
    }
    atomic_write_text(&gi_path, DATA_GITIGNORE)
}

fn ensure_git_identity(data_dir: &Path) {
    let has_name = run_git(Some(data_dir), &["config", "user.name"], None)
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    if !has_name {
        let _ = run_git(Some(data_dir), &["config", "user.name", "Anchor Sync"], None);
    }
    let has_email = run_git(Some(data_dir), &["config", "user.email"], None)
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    if !has_email {
        let _ = run_git(
            Some(data_dir),
            &["config", "user.email", "anchor@local.sync"],
            None,
        );
    }
}

/// 解析 `git status --porcelain=v2 --branch` 输出，一次提取分支名、脏文件数、ahead/behind、是否空仓与是否分离头指针
fn parse_porcelain_v2_branch_output(output: &str) -> (String, usize, Option<(usize, usize)>, bool, bool) {
    let mut branch = String::new();
    let mut dirty_count = 0usize;
    let mut ab: Option<(usize, usize)> = None;
    let mut is_initial = false;
    let mut is_detached = false;

    for line in output.lines() {
        if let Some(rest) = line.strip_prefix("# branch.oid ") {
            if rest.trim() == "(initial)" {
                is_initial = true;
            }
        } else if let Some(rest) = line.strip_prefix("# branch.head ") {
            let trimmed = rest.trim();
            if trimmed == "(detached)" {
                // 分离头指针状态仅通过 is_detached 标识表达，保持 branch 为空避免污染持久化配置与同步命令
                is_detached = true;
            } else if !trimmed.is_empty() {
                branch = trimmed.to_string();
            }
        } else if let Some(rest) = line.strip_prefix("# branch.ab ") {
            let mut parts = rest.split_whitespace();
            if let (Some(a_str), Some(b_str)) = (parts.next(), parts.next()) {
                let ahead = a_str.trim_start_matches('+').parse::<usize>().ok();
                let behind = b_str.trim_start_matches('-').parse::<usize>().ok();
                if let (Some(a), Some(b)) = (ahead, behind) {
                    ab = Some((a, b));
                }
            }
        } else if !line.starts_with('#') && !line.trim().is_empty() {
            dirty_count += 1;
        }
    }

    if !is_detached && branch.is_empty() {
        branch = "main".to_string();
    }
    (branch, dirty_count, ab, is_initial, is_detached)
}

/// 读取并解析工作区 `git status --porcelain=v2 --branch` 原始状态（供写路径严格校验，失败时直接透传错误）
fn read_porcelain_v2_branch_status(
    data_dir: &Path,
) -> Result<(String, usize, Option<(usize, usize)>, bool, bool), String> {
    let out = run_git(
        Some(data_dir),
        &["status", "--porcelain=v2", "--branch"],
        None,
    )?;
    Ok(parse_porcelain_v2_branch_output(&out))
}

/// 读取当前工作区 Git 完整状态（包含最近 10 条提交日志）
pub fn get_git_status(data_dir: &Path) -> GitStatus {
    get_git_status_with_options(data_dir, true)
}

/// 按需读取当前工作区 Git 状态：合并分支/脏文件/超前落后为单次 `status --porcelain=v2 --branch`，可选跳过 `git log`
pub fn get_git_status_with_options(data_dir: &Path, include_commits: bool) -> GitStatus {
    let Some((_bin, git_version)) = resolve_git_binary_and_version() else {
        return GitStatus {
            git_available: false,
            git_version: String::new(),
            is_repo: false,
            remote_url: String::new(),
            branch: "main".to_string(),
            is_detached: false,
            dirty_count: 0,
            ahead: 0,
            behind: 0,
            recent_commits: vec![],
        };
    };

    let is_repo = data_dir.join(".git").exists()
        || run_git(Some(data_dir), &["rev-parse", "--is-inside-work-tree"], None)
            .map(|s| s.trim() == "true")
            .unwrap_or(false);

    if !is_repo {
        return GitStatus {
            git_available: true,
            git_version,
            is_repo: false,
            remote_url: String::new(),
            branch: "main".to_string(),
            is_detached: false,
            dirty_count: 0,
            ahead: 0,
            behind: 0,
            recent_commits: vec![],
        };
    }

    let remote_url = run_git(Some(data_dir), &["remote", "get-url", "origin"], None)
        .map(|s| s.trim().to_string())
        .unwrap_or_default();

    let (branch, dirty_count, parsed_ab, is_initial, is_detached) =
        read_porcelain_v2_branch_status(data_dir)
            .unwrap_or_else(|_| ("main".to_string(), 0, None, false, false));

    let (ahead, behind) = match parsed_ab {
        Some(ab) => ab,
        // 无上游跟踪分支但已绑定远端、非空仓且非分离头指针时，回退查 HEAD...origin/{branch} 保持与既有行为一致
        None if !remote_url.is_empty() && !is_initial && !is_detached => run_git(
            Some(data_dir),
            &[
                "rev-list",
                "--left-right",
                "--count",
                &format!("HEAD...origin/{branch}"),
            ],
            None,
        )
        .ok()
        .and_then(|s| {
            let mut parts = s.split_whitespace();
            let a = parts.next()?.parse::<usize>().ok()?;
            let b = parts.next()?.parse::<usize>().ok()?;
            Some((a, b))
        })
        .unwrap_or((0, 0)),
        None => (0, 0),
    };

    let recent_commits = if include_commits {
        run_git(
            Some(data_dir),
            &[
                "log",
                "-n",
                "10",
                "--pretty=format:%h%x1f%s%x1f%ad",
                "--date=format:%Y-%m-%d %H:%M",
            ],
            None,
        )
        .ok()
        .map(|out| {
            out.lines()
                .filter_map(|line| {
                    let mut p = line.split('\x1f');
                    let hash = p.next()?.trim().to_string();
                    let message = p.next()?.trim().to_string();
                    let date = p.next()?.trim().to_string();
                    if hash.is_empty() {
                        return None;
                    }
                    Some(GitCommitInfo {
                        hash,
                        message,
                        date,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
    } else {
        Vec::new()
    };

    GitStatus {
        git_available: true,
        git_version,
        is_repo: true,
        remote_url,
        branch,
        is_detached,
        dirty_count,
        ahead,
        behind,
        recent_commits,
    }
}

pub fn git_test_connection(remote_url: &str, auth: &GitAuth) -> GitConnectionResult {
    let url = remote_url.trim();
    if url.is_empty() {
        return GitConnectionResult {
            ok: false,
            default_branch: "main".to_string(),
            message: "请先输入 Git 仓库地址".to_string(),
        };
    }

    match run_git(None, &["ls-remote", "--symref", url, "HEAD"], Some(auth)) {
        Ok(out) => {
            let mut default_branch = "main".to_string();
            for line in out.lines() {
                if let Some(rest) = line.strip_prefix("ref: refs/heads/") {
                    if let Some(name) = rest.split_whitespace().next() {
                        default_branch = name.to_string();
                        break;
                    }
                }
            }
            GitConnectionResult {
                ok: true,
                default_branch,
                message: "连接成功".to_string(),
            }
        }
        Err(err) => GitConnectionResult {
            ok: false,
            default_branch: "main".to_string(),
            message: err,
        },
    }
}

pub fn git_init_bind(data_dir: &Path, remote_url: &str, branch: &str) -> Result<GitStatus, String> {
    let url = remote_url.trim();
    if url.is_empty() {
        return Err("Git 仓库地址不能为空".to_string());
    }
    let raw_branch = branch.trim();
    let target_branch = if raw_branch.is_empty() {
        "main"
    } else if is_valid_git_branch_name(raw_branch) {
        raw_branch
    } else {
        return Err(format!(
            "无效的同步分支名：{raw_branch}，请填写合法分支名（如 main）"
        ));
    };

    fs::create_dir_all(data_dir)
        .map_err(|e| format!("Failed to prepare data dir: {e}"))?;

    if !data_dir.join(".git").exists() {
        run_git(Some(data_dir), &["init"], None)?;
        run_git(
            Some(data_dir),
            &["symbolic-ref", "HEAD", &format!("refs/heads/{target_branch}")],
            None,
        )
        .map_err(|e| format!("初始化默认分支 {target_branch} 失败：{e}"))?;
    }

    ensure_data_gitignore(data_dir)?;
    ensure_git_identity(data_dir);

    let has_origin = run_git(Some(data_dir), &["remote", "get-url", "origin"], None).is_ok();
    if has_origin {
        run_git(Some(data_dir), &["remote", "set-url", "origin", url], None)?;
    } else {
        run_git(Some(data_dir), &["remote", "add", "origin", url], None)?;
    }

    Ok(get_git_status(data_dir))
}

pub fn git_clone_into_dir(
    remote_url: &str,
    target_dir: &Path,
    branch: &str,
    auth: &GitAuth,
) -> Result<GitStatus, String> {
    let url = remote_url.trim();
    if url.is_empty() {
        return Err("Git 仓库地址不能为空".to_string());
    }
    if target_dir.join(".git").exists() {
        return Err("目标目录已经是 Git 仓库，请直接使用「切换目录」或「绑定当前目录」".to_string());
    }
    if target_dir.exists() {
        let non_empty = fs::read_dir(target_dir)
            .ok()
            .map(|mut rd| rd.next().is_some())
            .unwrap_or(false);
        if non_empty {
            return Err("目标目录非空，请选择一个空文件夹来克隆远端数据仓库".to_string());
        }
    } else {
        fs::create_dir_all(target_dir)
            .map_err(|e| format!("Failed to create target dir: {e}"))?;
    }

    let raw_branch = branch.trim();
    if !raw_branch.is_empty() && !is_valid_git_branch_name(raw_branch) {
        return Err(format!(
            "无效的同步分支名：{raw_branch}，请填写合法分支名（如 main）"
        ));
    }

    let target_str = target_dir.to_string_lossy().to_string();
    let mut args = vec!["clone"];
    if !raw_branch.is_empty() {
        args.push("--branch");
        args.push(raw_branch);
    }
    args.push(url);
    args.push(&target_str);

    // If specified branch doesn't exist yet (e.g. empty repo), fallback to plain clone
    if let Err(first_err) = run_git(None, &args, Some(auth)) {
        if !raw_branch.is_empty() {
            run_git(None, &["clone", url, &target_str], Some(auth))
                .map_err(|_| first_err)?;
        } else {
            return Err(first_err);
        }
    }

    let _ = ensure_data_gitignore(target_dir);
    ensure_git_identity(target_dir);
    Ok(get_git_status(target_dir))
}

fn backup_local_attachments(data_dir: &Path) -> Option<PathBuf> {
    let att_dir = data_dir.join("attachments");
    if !att_dir.is_dir() {
        return None;
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let backup_dir = std::env::temp_dir().join(format!("anchor-att-bak-{nanos}"));
    if fs::create_dir_all(&backup_dir).is_err() {
        return None;
    }
    let mut copied = 0usize;
    if let Ok(entries) = fs::read_dir(&att_dir) {
        for e in entries.flatten() {
            let p = e.path();
            if p.is_file() {
                if let Some(name) = p.file_name() {
                    if fs::copy(&p, backup_dir.join(name)).is_ok() {
                        copied += 1;
                    }
                }
            }
        }
    }
    if copied > 0 {
        Some(backup_dir)
    } else {
        let _ = fs::remove_dir_all(&backup_dir);
        None
    }
}

fn restore_missing_attachments(backup_dir: &Path, data_dir: &Path) {
    let dst_dir = data_dir.join("attachments");
    let _ = fs::create_dir_all(&dst_dir);
    if let Ok(entries) = fs::read_dir(backup_dir) {
        for e in entries.flatten() {
            let src = e.path();
            if src.is_file() {
                if let Some(name) = src.file_name() {
                    let dst = dst_dir.join(name);
                    if !dst.exists() {
                        let _ = fs::copy(&src, &dst);
                    }
                }
            }
        }
    }
    let _ = fs::remove_dir_all(backup_dir);
}

/// 递归备份 `<dataDir>/docs/` 与 `<dataDir>/reports/` 至临时目录，保护变基冲突重置时的本地知识库与报告
fn backup_local_docs_and_reports(data_dir: &Path) -> Option<PathBuf> {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let pid = std::process::id();
    let backup_root = std::env::temp_dir().join(format!("anchor-docs-bak-{pid}-{nanos}"));
    let mut copied = 0usize;

    fn copy_tree(src: &Path, dst: &Path, copied: &mut usize) {
        let Ok(entries) = fs::read_dir(src) else {
            return;
        };
        let _ = fs::create_dir_all(dst);
        for entry in entries.flatten() {
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            let p = entry.path();
            let Some(name) = p.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if name.ends_with(".tmp") || name == ".DS_Store" || name == "Thumbs.db" {
                continue;
            }
            let target = dst.join(name);
            if ft.is_dir() {
                copy_tree(&p, &target, copied);
            } else if ft.is_file() && fs::copy(&p, &target).is_ok() {
                *copied += 1;
            }
        }
    }

    for folder in ["docs", "reports"] {
        let src_dir = data_dir.join(folder);
        if src_dir.is_dir() {
            copy_tree(&src_dir, &backup_root.join(folder), &mut copied);
        }
    }

    if copied > 0 {
        Some(backup_root)
    } else {
        let _ = fs::remove_dir_all(&backup_root);
        None
    }
}

/// 收集目录下所有文件的相对 POSIX 路径列表
fn collect_relative_files(root: &Path, current: &Path, out: &mut Vec<String>) {
    let Ok(entries) = fs::read_dir(current) else {
        return;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            collect_relative_files(root, &p, out);
        } else if p.is_file() {
            if let Ok(rel) = p.strip_prefix(root) {
                let posix = rel.to_string_lossy().replace('\\', "/");
                out.push(posix);
            }
        }
    }
}

/// 为内容分叉的本地文档生成同目录冲突副本路径（`<stem>.conflict-YYYYMMDD-HHMMSS.<ext>`）
fn build_conflict_copy_rel_path(data_dir: &Path, rel_posix: &str, stamp: &str) -> String {
    let path = Path::new(rel_posix);
    let parent = path
        .parent()
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_default();
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("doc");
    let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("");

    let format_name = |suffix: &str| -> String {
        let file = if ext.is_empty() {
            format!("{stem}.conflict-{stamp}{suffix}")
        } else {
            format!("{stem}.conflict-{stamp}{suffix}.{ext}")
        };
        if parent.is_empty() {
            file
        } else {
            format!("{parent}/{file}")
        }
    };

    let first = format_name("");
    if !data_dir.join(&first).exists() {
        return first;
    }
    for idx in 2..=99 {
        let candidate = format_name(&format!("-{idx}"));
        if !data_dir.join(&candidate).exists() {
            return candidate;
        }
    }
    format_name(&format!("-{}", std::process::id()))
}

/// 合并远端与本地 `docs/meta.json` 目录排序映射，保留远端顺序并补入本地新增项
fn merge_docs_meta_bytes(remote_bytes: &[u8], local_bytes: &[u8]) -> Option<Vec<u8>> {
    let mut remote_val: serde_json::Value = serde_json::from_slice(remote_bytes).ok()?;
    let local_val: serde_json::Value = serde_json::from_slice(local_bytes).ok()?;
    let (Some(r_obj), Some(l_obj)) = (remote_val.as_object_mut(), local_val.as_object()) else {
        return None;
    };
    for (dir_key, l_list_val) in l_obj {
        let Some(l_arr) = l_list_val.as_array() else {
            continue;
        };
        match r_obj.get_mut(dir_key).and_then(|v| v.as_array_mut()) {
            Some(r_arr) => {
                let mut seen: HashSet<String> = r_arr
                    .iter()
                    .filter_map(|v| v.as_str().map(|s| s.to_string()))
                    .collect();
                for item in l_arr {
                    if let Some(s) = item.as_str() {
                        if seen.insert(s.to_string()) {
                            r_arr.push(serde_json::Value::String(s.to_string()));
                        }
                    }
                }
            }
            None => {
                r_obj.insert(dir_key.clone(), l_list_val.clone());
            }
        }
    }
    let pretty = serde_json::to_string_pretty(&remote_val).ok()?;
    Some((pretty + "\n").into_bytes())
}

/// 变基冲突 `git reset --hard` 后按三路语义无损恢复本地知识库与报告，并返回生成的冲突副本相对路径
fn restore_local_docs_and_reports_after_reset(
    backup_root: &Path,
    data_dir: &Path,
    base_rev: Option<&str>,
    tracker: &SelfWriteTracker,
) -> Vec<String> {
    let mut conflict_copies = Vec::new();
    let mut rel_files = Vec::new();
    collect_relative_files(backup_root, backup_root, &mut rel_files);
    rel_files.sort();
    let stamp = Local::now().format("%Y%m%d-%H%M%S").to_string();

    for rel in rel_files {
        let src = backup_root.join(&rel);
        let dst = data_dir.join(&rel);
        let Ok(local_bytes) = fs::read(&src) else {
            continue;
        };
        let base_bytes = base_rev.and_then(|rev| {
            let spec = format!("{rev}:{rel}");
            run_git_raw(Some(data_dir), &["show", &spec], None).ok()
        });

        if !dst.exists() {
            match base_bytes {
                None => {
                    // 本地新增文件：直接无损还原
                    if let Some(parent) = dst.parent() {
                        let _ = fs::create_dir_all(parent);
                    }
                    tracker.record(&dst);
                    let _ = fs::write(&dst, &local_bytes);
                }
                Some(ref base) if base == &local_bytes => {
                    // 远端已删除且本地未修改：尊重远端删除
                }
                Some(_) => {
                    // 改删冲突：本地改过但远端删了，保留为本地冲突副本不丢稿
                    let copy_rel = build_conflict_copy_rel_path(data_dir, &rel, &stamp);
                    let copy_dst = data_dir.join(&copy_rel);
                    if let Some(parent) = copy_dst.parent() {
                        let _ = fs::create_dir_all(parent);
                    }
                    tracker.record(&copy_dst);
                    if fs::write(&copy_dst, &local_bytes).is_ok() {
                        conflict_copies.push(copy_rel);
                    }
                }
            }
            continue;
        }

        let Ok(remote_bytes) = fs::read(&dst) else {
            continue;
        };
        if local_bytes == remote_bytes {
            continue;
        }

        // 目录排序元数据文件做结构化合并，避免产生冗余冲突副本
        if rel == "docs/meta.json" {
            if let Some(merged) = merge_docs_meta_bytes(&remote_bytes, &local_bytes) {
                tracker.record(&dst);
                let _ = fs::write(&dst, merged);
            }
            continue;
        }

        if let Some(ref base) = base_bytes {
            if &remote_bytes == base {
                // 远端未修改、仅本地修改：直接恢复本地版本覆盖原路径
                tracker.record(&dst);
                let _ = fs::write(&dst, &local_bytes);
                continue;
            }
            if &local_bytes == base {
                // 本地未修改、仅远端修改：保留远端最新版本
                continue;
            }
        }

        // 真正两端分叉冲突：保留远端原文件名，将本地版本另存同目录冲突副本
        let copy_rel = build_conflict_copy_rel_path(data_dir, &rel, &stamp);
        let copy_dst = data_dir.join(&copy_rel);
        if let Some(parent) = copy_dst.parent() {
            let _ = fs::create_dir_all(parent);
        }
        tracker.record(&copy_dst);
        if fs::write(&copy_dst, &local_bytes).is_ok() {
            conflict_copies.push(copy_rel);
        }
    }

    let _ = fs::remove_dir_all(backup_root);
    conflict_copies
}

fn record_all_json_self_writes(data_dir: &Path, tracker: &SelfWriteTracker) {
    for name in [
        "meta.json",
        "tasks.json",
        "projects.json",
        "notes.json",
        "stickies.json",
        "members.json",
        "assignments.json",
    ] {
        tracker.record(&data_dir.join(name));
    }
    if let Ok(entries) = fs::read_dir(data_dir.join("daily")) {
        for e in entries.flatten() {
            tracker.record(&e.path());
        }
    }
}

/// Fetches remote updates and integrates them cleanly.
/// If a rebase conflict happens (two machines edited the same JSON shard offline),
/// aborts the textual conflict, resets cleanly to remote + unions attachments & docs,
/// and returns both `local_bundle` and `remote_bundle` so the frontend performs
/// lossless record-level LWW semantic merge via `mergeWorkspaces`.
pub fn git_pull_prepare(
    data_dir: &Path,
    branch: &str,
    auth: &GitAuth,
    tracker: &SelfWriteTracker,
) -> Result<GitPullResult, String> {
    if !data_dir.join(".git").exists() {
        return Err("当前数据目录尚未初始化 Git 仓库".to_string());
    }
    ensure_data_gitignore(data_dir)?;
    ensure_git_identity(data_dir);

    let (current_branch, _, _, _, is_detached) = read_porcelain_v2_branch_status(data_dir)
        .map_err(|e| format!("读取当前 Git 仓库状态失败：{e}"))?;
    if is_detached {
        return Err(
            "当前 Git 仓库处于分离头指针（detached HEAD）状态，请先切回正常分支（如 main）后再拉取同步"
                .to_string(),
        );
    }
    let active_branch = if is_valid_git_branch_name(branch) {
        branch.trim().to_string()
    } else if is_valid_git_branch_name(&current_branch) {
        current_branch
    } else {
        return Err("未检测到有效的同步分支名，请在设置页填写合法分支（如 main）".to_string());
    };

    let local_bundle = load_workspace(data_dir)?;

    // Fetch remote
    run_git(Some(data_dir), &["fetch", "origin"], Some(auth))?;

    let remote_ref = format!("origin/{active_branch}");
    let remote_exists = run_git(Some(data_dir), &["rev-parse", "--verify", &remote_ref], None).is_ok();
    if !remote_exists {
        return Ok(GitPullResult {
            outcome: "empty_remote".to_string(),
            had_conflict: false,
            local_bundle: None,
            remote_bundle: None,
            conflict_doc_copies: vec![],
        });
    }

    // Commit any uncommitted local changes before pull/rebase so nothing is lost
    let dirty = run_git(Some(data_dir), &["status", "--porcelain"], None)
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    if dirty {
        run_git(Some(data_dir), &["add", "-A"], None)?;
        let head_before = run_git(Some(data_dir), &["rev-parse", "--verify", "HEAD"], None).is_ok();
        let has_staged = if head_before {
            run_git(Some(data_dir), &["diff", "--cached", "--quiet"], None).is_err()
        } else {
            run_git(Some(data_dir), &["status", "--porcelain"], None)
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false)
        };
        if has_staged {
            let msg = format!("sync(anchor): local snapshot {}", Local::now().format("%Y-%m-%d %H:%M"));
            run_git(Some(data_dir), &["commit", "-m", &msg], None)?;
        }
    }

    // Evaluate HEAD *after* committing local files so binding a populated local folder to a
    // non-empty remote (e.g. initialized with README.md or existing data) never discards local
    // records via `checkout -B`, and instead cleanly rebases or falls back to semantic_merge.
    let head_exists = run_git(Some(data_dir), &["rev-parse", "--verify", "HEAD"], None).is_ok();

    // Check if remote actually has commits we don't have
    if head_exists {
        let behind_cnt = run_git(
            Some(data_dir),
            &["rev-list", "--count", &format!("HEAD..{remote_ref}")],
            None,
        )
        .ok()
        .and_then(|s| s.trim().parse::<usize>().ok())
        .unwrap_or(0);

        if behind_cnt == 0 {
            return Ok(GitPullResult {
                outcome: "up_to_date".to_string(),
                had_conflict: false,
                local_bundle: None,
                remote_bundle: None,
                conflict_doc_copies: vec![],
            });
        }
    }

    // 冲突前记录本地与远端共同祖先（merge-base），并备份附件、知识库与复盘报告
    let merge_base_rev = if head_exists {
        run_git(Some(data_dir), &["merge-base", "HEAD", &remote_ref], None)
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    } else {
        None
    };
    let att_backup = backup_local_attachments(data_dir);
    let docs_backup = backup_local_docs_and_reports(data_dir);
    record_all_json_self_writes(data_dir, tracker);

    let pull_ok = if head_exists {
        run_git(
            Some(data_dir),
            &["pull", "--rebase", "origin", &active_branch],
            Some(auth),
        )
        .is_ok()
    } else {
        // Fresh local repo with no commits yet: check out remote branch
        run_git(
            Some(data_dir),
            &["checkout", "-B", &active_branch, &remote_ref],
            None,
        )
        .is_ok()
    };

    if pull_ok {
        if let Some(bak) = att_backup {
            restore_missing_attachments(&bak, data_dir);
        }
        if let Some(bak) = docs_backup {
            let _ = fs::remove_dir_all(bak);
        }
        record_all_json_self_writes(data_dir, tracker);
        let updated = load_workspace(data_dir)?;
        return Ok(GitPullResult {
            outcome: "updated".to_string(),
            had_conflict: false,
            local_bundle: None,
            remote_bundle: Some(updated),
            conflict_doc_copies: vec![],
        });
    }

    // Rebase conflicted: cleanly abort, align to remote, union attachments & docs, and let frontend semantic-merge!
    let _ = run_git(Some(data_dir), &["rebase", "--abort"], None);
    let _ = run_git(Some(data_dir), &["merge", "--abort"], None);
    run_git(Some(data_dir), &["reset", "--hard", &remote_ref], None)?;
    if let Some(bak) = att_backup {
        restore_missing_attachments(&bak, data_dir);
    }
    let conflict_doc_copies = if let Some(bak) = docs_backup {
        restore_local_docs_and_reports_after_reset(
            &bak,
            data_dir,
            merge_base_rev.as_deref(),
            tracker,
        )
    } else {
        vec![]
    };
    let _ = ensure_data_gitignore(data_dir);
    record_all_json_self_writes(data_dir, tracker);
    let remote_bundle = load_workspace(data_dir)?;

    Ok(GitPullResult {
        outcome: "semantic_merge".to_string(),
        had_conflict: true,
        local_bundle: Some(local_bundle),
        remote_bundle: Some(remote_bundle),
        conflict_doc_copies,
    })
}

pub fn git_commit_and_push(
    data_dir: &Path,
    branch: &str,
    custom_message: Option<&str>,
    auth: &GitAuth,
) -> Result<GitPushResult, String> {
    if !data_dir.join(".git").exists() {
        return Err("当前数据目录尚未初始化 Git 仓库".to_string());
    }
    ensure_data_gitignore(data_dir)?;
    ensure_git_identity(data_dir);

    let (current_branch, _, _, _, is_detached) = read_porcelain_v2_branch_status(data_dir)
        .map_err(|e| format!("读取当前 Git 仓库状态失败：{e}"))?;
    if is_detached {
        return Err(
            "当前 Git 仓库处于分离头指针（detached HEAD）状态，请先切回正常分支（如 main）后再提交推送"
                .to_string(),
        );
    }
    let active_branch = if is_valid_git_branch_name(branch) {
        branch.trim().to_string()
    } else if is_valid_git_branch_name(&current_branch) {
        current_branch.clone()
    } else {
        return Err("未检测到有效的同步分支名，请在设置页填写合法分支（如 main）".to_string());
    };

    // Ensure local branch name matches configured target branch
    let head_exists = run_git(Some(data_dir), &["rev-parse", "--verify", "HEAD"], None).is_ok();
    if current_branch != active_branch {
        if head_exists {
            // 先检测目标本地分支是否已存在，拒绝强制覆盖已有分支；不存在时改用非强制重命名
            let target_ref = format!("refs/heads/{active_branch}");
            let target_exists = run_git(
                Some(data_dir),
                &["rev-parse", "--verify", "--quiet", &target_ref],
                None,
            )
            .is_ok();
            if target_exists {
                return Err(format!(
                    "当前位于分支 {current_branch}，且本地已存在同名分支 {active_branch}；为防止覆盖本地分支，请手动切换分支或在设置页调整同步分支后再提交推送"
                ));
            }
            run_git(Some(data_dir), &["branch", "-m", &active_branch], None)
                .map_err(|e| format!("重命名本地分支至 {active_branch} 失败：{e}"))?;
        } else {
            // 空仓库尚无提交时先对齐初始分支引用，避免首个提交落到默认旧分支导致后续推送失败
            run_git(
                Some(data_dir),
                &["symbolic-ref", "HEAD", &format!("refs/heads/{active_branch}")],
                None,
            )
            .map_err(|e| format!("初始化默认分支 {active_branch} 失败：{e}"))?;
        }
    }

    run_git(Some(data_dir), &["add", "-A"], None)?;
    let has_staged = if head_exists {
        run_git(Some(data_dir), &["diff", "--cached", "--quiet"], None).is_err()
    } else {
        run_git(Some(data_dir), &["status", "--porcelain"], None)
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false)
    };

    let mut committed = false;
    if has_staged {
        let default_msg = format!("sync(anchor): {}", Local::now().format("%Y-%m-%d %H:%M"));
        let msg = custom_message
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or(&default_msg);
        run_git(Some(data_dir), &["commit", "-m", msg], None)?;
        committed = true;
    }

    let has_any_commit = run_git(Some(data_dir), &["rev-parse", "--verify", "HEAD"], None).is_ok();
    let mut pushed = false;
    if has_any_commit {
        run_git(
            Some(data_dir),
            &["push", "-u", "origin", &active_branch],
            Some(auth),
        )?;
        pushed = true;
    }

    Ok(GitPushResult {
        committed,
        pushed,
        status: get_git_status(data_dir),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::{save_attachment_bytes, save_shard};
    use tempfile::TempDir;

    #[test]
    fn syncs_between_two_clones_and_recovers_cleanly_from_json_conflict() {
        if find_git_binary().is_none() {
            return;
        }
        let bare = TempDir::new().unwrap();
        run_git(Some(bare.path()), &["init", "--bare"], None).unwrap();
        let remote_url = bare.path().to_string_lossy().to_string();

        let mac = TempDir::new().unwrap();
        let win = TempDir::new().unwrap();
        let tracker = SelfWriteTracker::default();
        let auth = GitAuth::default();

        // 1. Mac initializes, writes initial task, binds & pushes to bare remote
        save_shard(
            mac.path(),
            "tasks",
            r#"[{"id":"t1","title":"Shared","updatedAt":1000}]"#,
            &tracker,
        )
        .unwrap();
        git_init_bind(mac.path(), &remote_url, "main").unwrap();
        let push1 = git_commit_and_push(mac.path(), "main", Some("init"), &auth).unwrap();
        assert!(push1.committed);
        assert!(push1.pushed);

        // Verify .gitignore ignores .snapshots/
        assert!(mac.path().join(".gitignore").is_file());

        // 2. Windows clones from remote
        let win_repo = win.path().join("data");
        let st_win = git_clone_into_dir(&remote_url, &win_repo, "main", &auth).unwrap();
        assert!(st_win.is_repo);
        let win_loaded = load_workspace(&win_repo).unwrap();
        assert_eq!(win_loaded.tasks.as_array().unwrap().len(), 1);

        // 3. Both Mac and Windows edit tasks.json offline (conflict!) + Windows adds a local attachment
        save_shard(
            mac.path(),
            "tasks",
            r#"[{"id":"t1","title":"Mac edit","updatedAt":2000}]"#,
            &tracker,
        )
        .unwrap();
        git_commit_and_push(mac.path(), "main", Some("mac edit"), &auth).unwrap();

        save_shard(
            &win_repo,
            "tasks",
            r#"[{"id":"t1","title":"Win edit","updatedAt":3000},{"id":"t2","title":"Win new","updatedAt":3000}]"#,
            &tracker,
        )
        .unwrap();
        let win_att = save_attachment_bytes(&win_repo, "win.png", "image/png", &[1, 2, 3]).unwrap();

        // 4. Windows pulls -> detects conflict -> cleanly triggers semantic_merge with BOTH bundles + preserves attachment!
        let pull_res = git_pull_prepare(&win_repo, "main", &auth, &tracker).unwrap();
        assert_eq!(pull_res.outcome, "semantic_merge");
        assert!(pull_res.had_conflict);
        assert_eq!(
            pull_res.local_bundle.unwrap().tasks.as_array().unwrap().len(),
            2
        );
        assert_eq!(
            pull_res.remote_bundle.unwrap().tasks[0]["title"],
            "Mac edit"
        );
        assert!(win_repo.join(&win_att.rel_path).is_file());
    }

    #[test]
    fn preserves_local_data_when_first_binding_to_non_empty_remote() {
        if find_git_binary().is_none() {
            return;
        }
        let bare = TempDir::new().unwrap();
        run_git(Some(bare.path()), &["init", "--bare"], None).unwrap();
        let remote_url = bare.path().to_string_lossy().to_string();
        let tracker = SelfWriteTracker::default();
        let auth = GitAuth::default();

        // Simulate a newly created Gitee/GitHub repo initialized with a README.md
        let seeder = TempDir::new().unwrap();
        git_init_bind(seeder.path(), &remote_url, "main").unwrap();
        fs::write(seeder.path().join("README.md"), "# My Anchor Data\n").unwrap();
        git_commit_and_push(seeder.path(), "main", Some("Initial README"), &auth).unwrap();

        // First-time user adds a local task BEFORE binding the remote repo
        let local_user = TempDir::new().unwrap();
        save_shard(
            local_user.path(),
            "tasks",
            r#"[{"id":"t-local","title":"Local first task","updatedAt":5000}]"#,
            &tracker,
        )
        .unwrap();
        git_init_bind(local_user.path(), &remote_url, "main").unwrap();

        let pull_res = git_pull_prepare(local_user.path(), "main", &auth, &tracker).unwrap();
        assert!(local_user.path().join("README.md").is_file());
        if pull_res.outcome == "semantic_merge" {
            let local_tasks = pull_res.local_bundle.unwrap().tasks;
            assert_eq!(local_tasks.as_array().unwrap().len(), 1);
            assert_eq!(local_tasks[0]["title"], "Local first task");
        } else {
            assert_eq!(pull_res.outcome, "updated");
            let tasks = pull_res.remote_bundle.unwrap().tasks;
            assert_eq!(tasks.as_array().unwrap().len(), 1);
            assert_eq!(tasks[0]["title"], "Local first task");
        }
    }

    #[test]
    fn external_roots_and_nested_external_imports_never_push_to_remote() {
        if find_git_binary().is_none() {
            return;
        }
        use crate::doc_roots::{
            handle_system_open_path, prune_overlapping_roots_for_data_dirs, resolve_doc_root,
            save_external_doc_asset_bytes,
        };
        use crate::docs::{import_md_folder_in_root, write_doc_file_in_root};
        use crate::storage::AppConfig;

        let tmp = TempDir::new().unwrap();
        let bare = tmp.path().join("remote.git");
        let git_ws = tmp.path().join("Anchor-Git");
        let local_ws = tmp.path().join("Anchor-Local");
        let ext_a = tmp.path().join("External-A");
        let ext_b = tmp.path().join("External-B");
        let ext_single = tmp.path().join("standalone.md");
        fs::create_dir_all(&bare).unwrap();
        fs::create_dir_all(git_ws.join("docs")).unwrap();
        fs::create_dir_all(&local_ws).unwrap();
        fs::create_dir_all(&ext_a).unwrap();
        fs::create_dir_all(&ext_b).unwrap();
        fs::write(ext_a.join("a.md"), "# External A\n").unwrap();
        fs::write(ext_b.join("b.md"), "# External B\n").unwrap();
        fs::write(&ext_single, "# Standalone Secret\n").unwrap();
        fs::write(git_ws.join("docs").join("ws.md"), "# Workspace Doc\n").unwrap();

        run_git(Some(&bare), &["init", "--bare"], None).unwrap();
        let remote_url = bare.to_string_lossy().to_string();
        let tracker = SelfWriteTracker::default();
        let auth = GitAuth::default();
        git_init_bind(&git_ws, &remote_url, "main").unwrap();

        let mut cfg = AppConfig::default_with_dir(local_ws.clone());
        cfg.storage_mode = "git".to_string();
        cfg.local_data_dir = local_ws.to_string_lossy().to_string();
        cfg.git_data_dir = git_ws.to_string_lossy().to_string();
        cfg.data_dir = cfg.git_data_dir.clone();

        // 1. 挂载外部文件夹 A 与外部单文件（模拟拖入外部工作区/主画布）
        let open_a = handle_system_open_path(&mut cfg, &ext_a);
        assert_eq!(open_a.kind, "externalFolder");
        let root_a_id = open_a.root_id.unwrap();
        let open_single = handle_system_open_path(&mut cfg, &ext_single);
        assert_eq!(open_single.kind, "externalDoc");

        // 2. 将外部文件夹 B 导入到外部文件夹 A 下（上下级关系），编辑文档并写入 .assets 图片
        let root_a = resolve_doc_root(&cfg, Some(&root_a_id)).unwrap();
        let imported = import_md_folder_in_root(&root_a, &ext_b, "", &tracker).unwrap();
        assert_eq!(imported.imported_docs.len(), 1);
        write_doc_file_in_root(&root_a, "a.md", "# External A Updated\n", &tracker).unwrap();
        save_external_doc_asset_bytes(
            &root_a,
            "a.md",
            "shot.png",
            &[0x89, b'P', b'N', b'G'],
            &tracker,
        )
        .unwrap();

        // 3. 对锚点工作区执行 Git 推送，远端裸仓严禁出现任何外部文件或图片
        git_commit_and_push(&git_ws, "main", Some("workspace sync"), &auth).unwrap();
        let remote_files = run_git(Some(&bare), &["ls-tree", "-r", "--name-only", "main"], None).unwrap();
        let lines: Vec<&str> = remote_files.lines().collect();
        assert!(lines.contains(&"docs/ws.md"));
        assert!(!lines.iter().any(|f| {
            f.contains("External-A")
                || f.contains("External-B")
                || f.contains("standalone")
                || f.contains("a.md")
                || f.contains("b.md")
                || f.contains("shot.png")
        }));

        // 4. 若后续克隆到已挂载外部根子目录，prune_overlapping_roots_for_data_dirs 必须自动卸载重叠根且不删磁盘文件
        let nested_clone_target = ext_a.join("cloned-ws");
        fs::create_dir_all(&nested_clone_target).unwrap();
        cfg.git_data_dir = nested_clone_target.to_string_lossy().to_string();
        cfg.data_dir = cfg.git_data_dir.clone();
        let pruned = prune_overlapping_roots_for_data_dirs(&mut cfg);
        assert_eq!(pruned.len(), 1);
        assert_eq!(pruned[0].id, root_a_id);
        assert!(ext_a.join("a.md").is_file());
    }
}
