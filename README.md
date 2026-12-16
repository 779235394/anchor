<div align="center">
  <img src="public/app-icon.png" width="96" height="96" alt="Anchor Icon" />
  <h1>Anchor · 锚点</h1>
  <p><strong>锚定每天最重要的一件事 — 本地优先的跨平台个人工作台</strong></p>
  <p>Local-first personal desktop workspace built with Deep Sea &amp; Liquid Glass design: Today Gauge tasks, Kanban flow, lunar schedule, Chartroom Markdown &amp; PDF knowledge base, quick capture, floating stickies, clothesline clipboard, screenshot OCR &amp; translation, Ship Log reviews, Git sync &amp; QR mobile companion.</p>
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

**Anchor（锚点）** 是一款采用 **Deep Sea Liquid Glass（深海 · 液态玻璃）** 设计语言的跨平台（macOS & Windows）**本地优先个人工作台**。数据以纯文本 JSON 与 Markdown 保存在你的电脑上，不绑定云端账号。围绕日常推进的完整链路——**待办列表、四列任务看板、农历日程排期、项目看板、「海图室」本地 Markdown & PDF 知识库、灵感速记、独立置顶桌面便签、顶部悬链剪贴板历史、窗口截图与离线 OCR 翻译、「航海日志」多维复盘、全局快捷键悬浮小窗与手机扫码协作**——提供克制、清晰的原生桌面体验。

> 产品官网与实时交互演示：**[https://779235394.github.io/anchor/](https://779235394.github.io/anchor/)**

## 核心特性

- **深海 · 液态玻璃全端视觉体系（`v1.5.0` 全面换代）**：
  - 采用「海图白（`#E9F0F1`）」与「深海石墨（`#12181C`）」双主题及 G0 等深线画布、G1 原生透光窗口玻璃、G2 滑动镜头控件与 G3 厚玻璃浮层四级材质；支持黄铜领衔的 5 档航海强调色（黄铜 / 深海蓝 / 海图青 / 航标绿 / 石墨）与 DIN 数字排版；
  - 主窗口动态建窗按平台挂载原生材质（macOS `Sidebar`、Windows 11 `Mica`、Windows 10 与浏览器沙箱自动回落清晰实色表面），支持 `prefers-reduced-transparency` / `prefers-reduced-motion` 无障碍降级；
  - 侧栏顶部内置 24 刻度「今日锚点」表盘，完成待办时展开三圈声呐波纹，任务流转采用四节点「航线状态条」，冷启动主窗呈现「抛锚」开场动画（设置页可开关与重播）。
- **「海图室」本地 Markdown & PDF 知识库**：
  - **纯明文零锁定 + `.pdf` 收纳预览**：以真实目录、标准 `.md` 与 `.pdf` 文件存放在 `<dataDir>/docs/`（兼容 VS Code / Typora 热重载）；支持 `.pdf` 导入/拖入、懒加载滚页预览（离线中文 `CMap`），可在 Markdown 中通过 `Cmd/Ctrl+K`、`[[` 或 `[文字](` 模糊引用 `.pdf` 直达；
  - **四平级模式与双主题统一纸面**：顶栏提供 `阅读 | 编辑 | 源码 | 分屏` 四个平级入口——阅读、编辑与源码统一采用自适应浅/深双主题的磨砂玻璃纸面，默认展开编辑格式工具栏与顶部多文档标签栏并配备高对比快捷键提示胶囊；分屏支持「左可视化编辑 ⇄ 右预览」与「左源码 ⇄ 右预览」自由切换，分隔带实时绘制黄铜「航线」连接当前光标行与右侧渲染块；
  - **高效率写作与出版级导出**：严格对齐 **Typora 原生快捷键**（免疫中文输入法），内置 `lowlight` 代码高亮、`KaTeX` 数学公式、`Mermaid` 矢量图表、五色海图提示块、`/` 斜杠菜单、划词气泡、右侧「水深计」大纲、多文档标签栏、双文档对照、单篇历史 `Diff` 以及矢量 A4 `PDF` / 自包含 `.html` / 海图高清长图导出。
- **窗口截图、离线 OCR 划选翻译 & 屏幕贴图（`⌥⇧A`）**：
  - 零编码原始 RGBA 冻结当前光标屏，支持 **App 窗口悬停预选**、8× 像素放大镜取色、5 项标注（含可二次编辑中文文字与重做栈）与**锁等比跨全屏屏幕贴图**；macOS 支持显示器插拔/合盖后自动重建预热面板，在任意全屏与分屏 Space 中即时置顶浮现；
  - 内置双端离线 **OCR 原位划选提字**（macOS Vision / Windows WinRT）与**单语言包离线原位覆盖翻译**（macOS Translation / 跨端 Mozilla Bergamot WASM）。
- **顶部「悬链衣夹」系统级剪贴板历史（`⌥V`）**：
  - 后台记录全系统纯文本（识别 URL 与 HEX/RGB 色值）与无损 PNG 图片，**自动跳过文件复制与密码管理器隐私标记**，缓存隔离于系统缓存目录（不污染工作区与 Git）；
  - 全透明顶部弧形悬链挂卡，支持图片与文本原地重命名与实时检索、收藏置顶、等比快速预览、`⌘1~9` 回焦粘贴与一键贴图。
- **左右分栏待办列表 + 四列任务看板 + 多列项目看板**：
  - 单框富文本/Markdown 正文录入（首行自动派生摘要，支持 `- [ ]` 清单与截图/附件一体化管理）；待办快建、任务看板与日程排期全面统一录入交互与液态玻璃下拉选择；逾期任务行首以 `2px` 航标红竖条与 DIN 逾期天数标识；
  - 四列看板（`待办 → 进行中 → 待确认 → 已完成`）支持拖拽排序与 G3 悬浮详情抽屉；多列项目看板支持 8 色分类、水位进度条与跨列拖拽改归属。
- **月 / 周 / 日 日程排期看板（含原生零依赖农历）**：
  - 支持单日/跨天日期区间与小时时间段排期；月视图内置农历与跨天项目色排期条，周/日视图提供 `00:00–24:00` 时间轴与航线当前时刻线；左侧「待排期池」支持直接拖入日历。
- **全局快捷键悬浮小窗（`⌥ Space`）+ 多开独立置顶桌面便签（`⌥⇧N`）**：
  - macOS 原生 `NSPanel` 突破全屏 Space 遮挡，可在任意应用上方打开 G3 厚玻璃快速记录小窗或独立多开 6 色桌面便签（支持 4 档透明度、逐张置顶与可控启动自启）。
- **移动端扫码访问与跨网实时协作（免装 App）**：
  - 电脑开机作为本地主机（内置 `axum` 回环 HTTP/SSE 服务 + `gzip` 压缩 + 内嵌 `cloudflared` 加密通道），手机在任意网络扫码直连 5-Tab 移动 Web，采用同一套深海液态玻璃设计与悬浮玻璃胶囊底栏，数据留在本机。
- **「航海日志」多维复盘（日 / 周 / 月 / 年 / 自定义）**：
  - 以横向仪表读数条、完成率水深计与 5 级水深热力日历呈现周期推进节奏，聚合已完成/新建待办、知识库文档、灵感明细与项目精力分布，支持复制 Markdown 或存为知识库文档。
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
