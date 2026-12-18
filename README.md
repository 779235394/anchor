<div align="center">
  <img src="public/app-icon.png" width="96" height="96" alt="Anchor Icon" />
  <h1>Anchor · 锚点</h1>
  <p><strong>锚定每天最重要的一件事 — 本地优先的跨平台个人工作台</strong></p>
  <p>Local-first personal desktop workspace with dark &amp; light modes and multiple themes: daily progress tasks, Kanban flow, lunar schedule, local Markdown &amp; PDF knowledge base with direct multi-folder editing, quick capture, floating stickies, clipboard history, screenshot OCR &amp; offline translation, multi-range reviews, Git sync &amp; QR mobile companion.</p>
  <p>
    <a href="https://779235394.github.io/anchor/"><img src="https://img.shields.io/badge/Official%20Website-779235394.github.io%2Fanchor-9B6A1A?style=flat-square" alt="Official Website" /></a>
    <img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows-12181C?style=flat-square" alt="Platform" />
    <img src="https://img.shields.io/badge/Built%20with-Tauri%202%20%2B%20React%2019%20%2B%20Rust-246F78?style=flat-square" alt="Stack" />
    <img src="https://img.shields.io/badge/Sync-Local%20Plaintext%20%2B%20Git-2B7A53?style=flat-square" alt="Local First + Git Sync" />
    <img src="https://img.shields.io/badge/License-All%20Rights%20Reserved-42515A?style=flat-square" alt="All Rights Reserved" />
  </p>
  <p>
    <strong><a href="https://779235394.github.io/anchor/">🌐 访问产品官网（交互动画演示 &amp; 自动识别平台下载）</a></strong>
    &nbsp;·&nbsp;
    <a href="https://github.com/779235394/anchor/releases">📦 Releases 下载</a>
    &nbsp;·&nbsp;
    <a href="./CHANGELOG.md">📝 更新日志</a>
  </p>
</div>

---

## 产品简介

**Anchor（锚点）** 是一款跨平台（macOS & Windows）**本地优先个人工作台**，内置深色、浅色双模式与多种主题配色。数据以纯文本 JSON 与 Markdown 保存在你的电脑上，不绑定云端账号。围绕日常推进的完整链路——**待办列表、四列任务看板、农历日程排期、项目看板、本地 Markdown & PDF 知识库、灵感速记、独立置顶桌面便签、顶部剪贴板历史、窗口截图与离线 OCR 翻译、多维个人复盘、全局快捷键悬浮小窗与手机扫码协作**——提供克制、清晰的原生桌面体验。

> 产品官网与实时交互演示：**[https://779235394.github.io/anchor/](https://779235394.github.io/anchor/)**

## 核心特性

- **深浅双模式与多种主题视觉体系**：
  - 支持深色模式、浅色模式与跟随系统切换，内置多套主题配色与清晰层级划分，搭配规范的数字排版；
  - 主窗口按平台原生挂载系统材质（macOS `Sidebar`、Windows 11 `Mica`、Windows 10 与浏览器沙箱自动回落清晰实色表面），支持降低透明度与减弱动效等无障碍适配；
  - 侧栏顶部内置今日进度表盘，任务完成提供细腻交互反馈与四态进度条，冷启动支持轻盈开场动画（设置页可开关与重播）。
- **本地 Markdown & PDF 知识库（支持直开本机任意文件夹）**：
  - **原地直开本机多文件夹与 `.md` 文件**：支持通过 `⌘O` / `⌘⇧O`、系统右键「打开方式」或拖到应用图标，直接打开并原地编辑电脑上任意多个外部文件夹与单文件（完整保留原 `CRLF`/`BOM` 编码、外部切分支自动热刷新、外部图片按同名 `.assets/` 规则归档并随重命名自动迁移），与工作区知识库并列管理且不污染同步目录；
  - **统一系统回收站防误删 + `.pdf` 收纳预览**：删除任意文档或文件夹统一移入系统废纸篓 / 回收站，随时可撤销找回；支持 `.pdf` 导入/拖入、懒加载滚页预览（离线中文 `CMap`），可在 Markdown 中通过 `Cmd/Ctrl+K`、`[[` 或 `[文字](` 模糊引用 `.pdf` 并组成双文档对照；
  - **四平级模式与双模式自适应纸面**：顶栏提供 `阅读 | 编辑 | 源码 | 分屏` 四个平级入口——阅读、编辑与源码统一采用自适应深浅双模式的柔和纸面，默认展开编辑格式工具栏与顶部多文档标签栏并配备高对比快捷键提示胶囊；分屏支持「左可视化编辑 ⇄ 右预览」与「左源码 ⇄ 右预览」自由切换，自动联动当前光标行与右侧渲染块；
  - **高效率写作与出版级导出**：严格对齐 **Typora 原生快捷键**（免疫中文输入法），内置 `lowlight` 代码高亮、`KaTeX` 数学公式、`Mermaid` 矢量图表、多色提示块、`/` 斜杠菜单、划词气泡、右侧悬浮大纲、多文档标签栏、双文档对照、单篇历史 `Diff` 以及矢量 A4 `PDF` / 自包含 `.html` / 双模式高清长图导出。
- **窗口截图、离线 OCR 划选翻译 & 屏幕贴图（`⌥⇧A`）**：
  - 零编码原始 RGBA 冻结当前光标屏，支持 **App 窗口悬停预选**、8× 像素放大镜取色、5 项标注（含可二次编辑中文文字与重做栈）与**锁等比跨全屏屏幕贴图**；macOS 支持显示器插拔/合盖后自动重建预热面板，在任意全屏与分屏 Space 中即时置顶浮现；
  - 内置双端离线 **OCR 原位划选提字**（macOS Vision / Windows WinRT）与**单语言包离线原位覆盖翻译**（macOS Translation / 跨端 Mozilla Bergamot WASM）。
- **顶部卡片式系统级剪贴板历史（`⌥V`）**：
  - 后台记录全系统纯文本（识别 URL 与 HEX/RGB 色值）与无损 PNG 图片，**自动跳过文件复制与密码管理器隐私标记**，缓存隔离于系统缓存目录（不污染工作区与 Git）；
  - 全透明顶部弧形挂卡视图，支持图片与文本原地重命名与实时检索、收藏置顶、等比快速预览、`⌘1~9` 回焦粘贴与一键贴图。
- **左右分栏待办列表 + 四列任务看板 + 多列项目看板**：
  - 单框富文本/Markdown 正文录入（首行自动派生摘要，支持 `- [ ]` 清单与截图/附件一体化管理）；待办快建、任务看板与日程排期全面统一录入交互；逾期任务行首清晰标识逾期天数；
  - 四列看板（`待办 → 进行中 → 待确认 → 已完成`）支持拖拽排序与悬浮详情抽屉；多列项目看板支持 8 色分类、进度条与跨列拖拽改归属。
- **月 / 周 / 日 日程排期看板（含原生零依赖农历）**：
  - 支持单日/跨天日期区间与小时时间段排期；月视图内置农历与跨天项目色排期条，周/日视图提供 `00:00–24:00` 时间轴与当前时刻线；左侧「待排期池」支持直接拖入日历。
- **全局快捷键悬浮小窗（`⌥ Space`）+ 多开独立置顶桌面便签（`⌥⇧N`）**：
  - macOS 原生 `NSPanel` 突破全屏 Space 遮挡，可在任意应用上方打开快速记录小窗或独立多开 6 色桌面便签（支持 4 档透明度、逐张置顶与可控启动自启）。
- **移动端扫码访问与跨网实时协作（免装 App）**：
  - 电脑开机作为本地主机（内置 `axum` 回环 HTTP/SSE 服务 + `gzip` 压缩 + 内嵌 `cloudflared` 加密通道），手机在任意网络扫码直连 5-Tab 移动 Web，与桌面端保持统一的多主题体验，数据留在本机。
- **多维个人复盘（日 / 周 / 月 / 年 / 自定义）**：
  - 以横向数据条、完成率统计仪表与 5 级热力日历呈现周期推进节奏，聚合已完成/新建待办、知识库文档、灵感明细与项目精力分布，支持复制 Markdown 或存为知识库文档。
- **本地明文存储 + 通用 Git 同步 + 应用内签名更新**：
  - 本地明文模式与 Git 云端同步模式双目录互斥隔离；支持 Gitee / GitLab / GitHub / 自建私有 Git，冲突按记录级 LWW + 软删除墓碑无损合并；Rust 原子写盘 + 7 天滚动快照 + Ed25519 数字签名应用内原地升级。

## 下载安装

推荐访问 **[Anchor 产品官网](https://779235394.github.io/anchor/)**（自动识别你的系统），或前往本仓库 **[Releases](https://github.com/779235394/anchor/releases)** 页面下载最新安装器：

- **macOS（Apple Silicon + Intel 通用版）**：下载 `Anchor_*_universal.dmg`，打开后拖入「应用程序」即可。
- **Windows（64 位）**：下载 `Anchor_*_x64-setup.exe`（NSIS 安装器）或 `.msi` 安装包运行安装。

> **跨设备同步推荐用法**：在「设置与数据 → 数据存储方式」中选择「Git 云端存储与同步」，填入私有 Gitee / GitLab / GitHub 仓库地址绑定即可；单机使用则开箱即走纯本地明文目录。

## 常用快捷键

| 快捷键 | 功能 |
| :--- | :--- |
| `⌥ Space`（macOS） / `Alt + Shift + Space`（Win） | **全局呼出悬浮快捷记录小窗**（灵感速记 / 快捷待办，可自定义） |
| `⌥⇧N`（macOS） / `Alt + Shift + N`（Win） | **全局新建独立置顶桌面便签**（可自定义） |
| `⌥V`（macOS） / `Alt + Shift + V`（Win） | **全局呼出顶部卡片式剪贴板历史**（可自定义；窗内支持 `⌘1~9` 秒贴、`⌘R`/`F2` 重命名、`Space` 快览、`⌘P` 贴图） |
| `⌥⇧A`（macOS） / `Alt + Shift + A`（Win） | **全局发起瞬时智能区域截图**（可自定义；支持窗口悬停预选、离线 OCR 划选提字、原位覆盖翻译、`C` 取色与跨全屏贴图） |
| `Cmd / Ctrl + O` / `Cmd / Ctrl + Shift + O` | 原地直开本机任意 `.md` 文档或外部项目文件夹（支持系统回收站防误删与热刷新） |
| `Cmd / Ctrl + K` | 全局 Spotlight 搜索；在知识库编辑正文时为 Typora 原生插入/编辑链接（支持模糊检索站内 `.md`/`.pdf` 文件名） |
| `Cmd / Ctrl + /` | 知识库内瞬切所见即所得 ⇄ `CodeMirror 6` Markdown 源码模式 |
| `Cmd / Ctrl + Shift + P` / `Cmd / Ctrl + Shift + ?` | 打开知识库专属命令面板 / 打开 Typora 原生快捷键速查浮窗 |
| `Cmd / Ctrl + Shift + L` / `Cmd / Ctrl + Shift + \` | 折展知识库左侧目录树 / 开关右侧双文档对照栏 |
| `F8` / `F9` | 知识库内切换段落聚光专注模式 / 打字机居中模式 |
| `Cmd / Ctrl + N` | 聚焦当前视图快速录入框 / 新建文档或便签 |
| `Cmd / Ctrl + 1 ~ 9` | 快速切换 9 个个人工作台主视图（知识库编辑正文内 `Cmd/Ctrl+0~6` 遵循 Typora 标题级别键位） |
| `Cmd / Ctrl + Enter` | 快捷提交当前录入或保存原地编辑 |
| `Cmd / Ctrl + V` | 直接粘贴截图或本地文件路径并自动归档至附件目录 |
| `Esc` | 依次关闭快捷小窗、Spotlight 搜索或右侧悬浮抽屉 |

## 仓库目录与本地开发

本仓库包含两个相互解耦的前端工程：

- **根目录（`src/` + `src-tauri/`）**：Anchor 桌面端与移动端伴侣主机（由 `.github/workflows/release.yml` 经 `v*` Tag 双端构建发布）；
- **独立官网目录（`website/`）**：Anchor 官方静态网站源码（由 `.github/workflows/pages.yml` 自动部署至 `https://779235394.github.io/anchor/`）。

```bash
# 桌面端：安装依赖与校验
pnpm install
pnpm test
pnpm build
cargo test --manifest-path src-tauri/Cargo.toml

# 桌面端：开发与本地打包
pnpm tauri dev
pnpm tauri build --bundles dmg,app

# 官方静态网站（独立子项目）
pnpm --dir website install
pnpm --dir website dev
pnpm --dir website build
```

---

## 版权声明（License）

本软件及本仓库中的全部源代码、界面设计、图标素材与构建产物均受版权保护，**保留所有权利（All Rights Reserved）**。未经版权方事先书面许可，禁止任何形式的复制、修改、商业使用或二次分发。详情请参阅根目录 [LICENSE](./LICENSE) 文件。

> Copyright © 2026 Anchor. All rights reserved.
