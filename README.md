<div align="center">
  <img src="public/app-icon.png" width="96" height="96" alt="Anchor Icon" />
  <h1>Anchor · 锚点</h1>
  <p><strong>锚定每天最重要的一件事 — 本地优先的跨平台个人深度工作台</strong></p>
  <p>Local-first personal desktop workbench for tasks, Kanban flow, lunar scheduling, full-featured Markdown &amp; PDF knowledge base, global quick capture, floating sticky notes, top clothesline clipboard history, instant smart screenshot with offline OCR &amp; translation, multi-range reviews, Git sync &amp; QR mobile companion</p>
  <p>
    <a href="https://779235394.github.io/anchor/"><img src="https://img.shields.io/badge/Official%20Website-779235394.github.io%2Fanchor-0A84FF?style=flat-square" alt="Official Website" /></a>
    <img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows-1D1D1F?style=flat-square" alt="Platform" />
    <img src="https://img.shields.io/badge/Built%20with-Tauri%202%20%2B%20React%2019%20%2B%20Rust-0D9488?style=flat-square" alt="Stack" />
    <img src="https://img.shields.io/badge/Sync-Local%20Plaintext%20%2B%20Git-34C759?style=flat-square" alt="Local First + Git Sync" />
    <img src="https://img.shields.io/badge/License-All%20Rights%20Reserved-6E6E73?style=flat-square" alt="All Rights Reserved" />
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

**Anchor（锚点）** 是一款采用 **Porcelain & Obsidian Glass（白瓷 · 曜石玻璃）** 视觉体系打造的跨平台（macOS & Windows）**本地优先个人桌面工作台**。它摒弃云端平台锁定、强制登录与繁杂打扰，围绕个人深度推进的完整闭环——**待办列表、四列任务看板、农历日程排期、项目看板、专业级本地 Markdown & PDF 知识库、灵感速记、独立置顶桌面便签、顶部悬链剪贴板历史、瞬时智能截图/贴图与离线 OCR 翻译、多维复盘、全局自定义快捷键悬浮小窗与手机扫码跨网协作**——提供极简、克制、零延迟的原生桌面体验。

> 产品官网与实时交互演示：**[https://779235394.github.io/anchor/](https://779235394.github.io/anchor/)**

## 核心特性

- **专业级本地 Markdown & PDF 知识库（`v1.4.0` 重磅升级）**：
  - **纯明文零锁定 + `.pdf` 收纳预览**：以真实操作系统目录、标准 `.md` 与 `.pdf` 文件存放在 `<dataDir>/docs/`（兼容 VS Code / Typora 热重载）；支持 `.pdf` 导入/拖入、按需懒加载滚页预览（视口虚拟化 + 离线中文 `CMap`），并可在 Markdown 中通过 `Cmd/Ctrl+K`、`[[` 或 `[文字](` 模糊检索文件名引用 `.pdf` 点击直达；
  - **双态专业编辑引擎**：所见即所得（`TipTap`）与 `CodeMirror 6` 源码/实时分屏预览毫秒互切（`Cmd/Ctrl+/`），配备 `lowlight` 双主题代码高亮卡片、按需懒加载 `KaTeX` 数学公式与 `Mermaid` 矢量图表，完整支持五色提示块（`> [!NOTE]` 等）、属性头、折叠块、脚注、上下标、键帽与 `[TOC]`；
  - **高心流写作体验**：严格对齐 **Typora 原生默认快捷键**（免疫中文输入法，附 `Cmd/Ctrl+Shift+?` 速查浮窗与 `Cmd/Ctrl+Shift+P` 知识库命令面板），配备 `/` 分类斜杠菜单、划词格式气泡、段落拖拽块手柄、语境右键菜单、`6×6` 表格网格与按列排序、图片缩放/图注/外链转存/离线 `OCR` 提字、智能网页富文本粘贴清洗、编辑态章节折叠与 `_templates/` 动态变量模板库；
  - **多文档工作区与出版级导出**：支持顶部多标签栏（前进/后退/撤销关闭）、`查看 / 编辑 / 预览` + `双文档对照` 三栏并存、双形态智能大纲（常驻轨道 ⇄ 悬浮迷你横杠）、全模式查找替换、文档间锚点跳转与重命名自动修链、一键排版美化、全格式导出（矢量 A4 `PDF` / 自包含 `.html` / 白瓷曜石高清长图 / 富文本复制）及单篇本地历史快照 `Diff` 恢复。
- **Porcelain & Obsidian Glass 全端玻璃美学与冷启动体验**：
  - 纯 WebView L0–L4 五级景深体系，浅色「白瓷玻璃」与深色「曜石玻璃」双态一致，支持 4 档强调色（蓝 / 靛 / 青 / 石墨）、中英双语实时跨窗同步与多窗口三级按需拆包极速启动，主窗口冷启动呈现「星盘引力融合」中心绽放开场过渡（暗色首帧零闪白，设置页可开关与重播）。
- **瞬时智能区域截图、离线 OCR 划选翻译 & 屏幕贴图（`⌥⇧A`）**：
  - 零编码原始 RGBA 毫秒级静默冻结当前光标屏，内置 **App 窗口级智能悬停预选**、8× 像素放大镜取色、5 项高分标注（含可二次编辑中文文字与重做栈）与**原生锁等比跨全屏屏幕贴图**；
  - 内置双端原生离线 **OCR 原位划选提字**（macOS Vision / Windows WinRT）与**单语言包离线原位覆盖翻译**（macOS 原生 Translation / 跨端 Mozilla Bergamot WASM），断网也能即截即译。
- **顶部「自然悬链衣夹」系统级剪贴板历史（`⌥V`）**：
  - 后台记录全系统纯文本（自动识别 URL 与 HEX/RGB 色值）与无损 PNG 图片，**自动跳过文件复制与密码管理器隐私标记**，缓存物理隔离于系统缓存目录（绝不污染工作区与 Git）；
  - 全透明顶部弧形悬链衣夹浮窗，支持**卡片原地自定义命名与实时秒搜**（图片与文本通用）、暖金衣夹永久收藏豁免、窗内等比快速预览、点击/`⌘1~9` 自动回焦粘贴及任意历史图片一键置顶贴图。
- **左右分栏待办列表 + 四列任务看板 + 多列项目看板**：
  - 统一单框富文本/Markdown 正文录入（首行自动派生摘要，支持常驻精简工具栏、`- [ ]` 清单与截图/附件一体化管理）；
  - 四列看板（`待办 → 进行中 → 待确认 → 已完成`）支持跨列/同列拖拽与 L3 圆角悬浮检视抽屉；多列项目看板支持 8 色分类与跨列拖拽改归属。
- **月 / 周 / 日 日程排期看板（含原生零依赖农历）**：
  - 支持单日/跨天日期区间与小时时间段排期；月视图内置精准农历与跨天连续玻璃横条，周/日视图提供 `00:00–24:00` 时间轴与当前时刻红线；左侧「未排期池」支持直接拖入日历。
- **全局快捷键悬浮小窗（`⌥ Space`）+ 多开独立置顶桌面便签（`⌥⇧N`）**：
  - macOS 原生 `NSPanel` 突破原生全屏 Space 遮挡，可在任意全屏应用上方瞬间呼出无边框速记小窗或独立多开 6 色磨砂桌面便签（支持 4 档透明度、逐张置顶与逐张可控启动自启）。
- **移动端扫码访问与跨网实时协作（免装 App）**：
  - 电脑开机作为本地主机（内置 `axum` 回环 HTTP/SSE 服务 + `gzip` 压缩 + 内嵌 `cloudflared` 安全加密通道），手机在 4G/5G 或任意 Wi-Fi 扫码一次性配对直连 5-Tab 移动 Web，数据 100% 留在本机。
- **多维度复盘（日 / 周 / 月 / 年 / 自定义）**：
  - 聚合已完成/新建待办、知识库文档、灵感明细与 8 色项目精力分布，支持一键复制纯净 Markdown 报告或按维度归档至知识库。
- **100% 本地明文存储 + 通用 Git 云端同步 + 应用内签名直更**：
  - 本地明文模式与 Git 云端同步模式互斥双目录隔离；支持 Gitee / GitLab / GitHub / 自建私有 Git，离线冲突按记录级 LWW + 软删除墓碑无损合并；Rust 原子写盘 + 7 天滚动快照自愈 + Ed25519 数字签名应用内原地升级。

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
| `⌥V`（macOS） / `Alt + Shift + V`（Win） | **全局呼出顶部「自然悬链衣夹」剪贴板历史**（可自定义；窗内支持 `⌘1~9` 秒贴、`⌘R`/`F2` 重命名、`Space` 快览、`⌘P` 贴图） |
| `⌥⇧A`（macOS） / `Alt + Shift + A`（Win） | **全局发起瞬时智能区域截图**（可自定义；支持窗口悬停预选、离线 OCR 划选提字、原位覆盖翻译、`C` 取色与跨全屏贴图） |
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
