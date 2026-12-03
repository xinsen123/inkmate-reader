# 墨伴 · InkMate Reader

[![CI](https://github.com/xinsen123/inkmate-reader/actions/workflows/ci.yml/badge.svg)](https://github.com/xinsen123/inkmate-reader/actions/workflows/ci.yml)
[![Release](https://github.com/xinsen123/inkmate-reader/actions/workflows/release.yml/badge.svg)](https://github.com/xinsen123/inkmate-reader/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-amber.svg)](./LICENSE)

本地优先的 AI 深度陪读桌面工作台，专为社科、学术与长文本精读设计。基于全栈 TypeScript + React 18 + Electron（内置 Node 24 原生 `node:sqlite`，零 C++ 原生编译依赖）。

> **直接下载安装/便携版**：前往右侧 [Releases](https://github.com/xinsen123/inkmate-reader/releases) 页面下载由 GitHub Actions 云端自动构建的 Windows 便携版 `.exe`，开箱即用。

## 核心特性

- **多格式本地书库与分类收藏夹**：支持 `.epub`、`.pdf`、`.docx`、`.html`、`.txt`、`.md` 与墨伴单书阅读包（`.moban.json`）拖拽/一键导入；首页自带「全部书籍 / 我的收藏 / 未分类 / 自定义收藏夹」侧栏、星标收藏与书名作者搜索，所有数据持久化在本地 SQLite 数据库。
- **纯净纸面阅读、跨段标注与超链接引用**：
  - 温润宣纸 / 深夜墨韵双主题、字号/行距/栏宽/字体微调与 Zen 专注模式；
  - 选中任意单段或跨多段文字，弹出极简「笔记 / 提问」菜单；
  - 笔记支持 Markdown 预览与外链直达，笔记（琥珀实下划线）与 AI 问答（赤褐虚下划线）精准锚定到选区起止偏移，跨段标注仅在整段选区末尾显示 1 个精致角标，单击下划线直达对应记录；
  - 支持给每条批注挂接**互联网超链接**与**跨章节/跨书精准段落引用**（在右侧分屏悬停段落可一键「引用到笔记」，点击跨书引用自动拉起分屏窗口并精准高亮定位目标段）。
- **数学公式渲染（KaTeX）与原版 PDF 画布 / 多模态框选识图**：
  - 全链路内置 **KaTeX** 数学排版引擎：AI 回答（含流式输出）、本地笔记预览、书页正文与分屏对比均支持行内（`$...$`、`\(...\)`）与块级（`$$...$$`、`\[...\]`）LaTeX 公式渲染，同时严格保护代码块与普通货币金额；正文划选已渲染的数学公式时自动还原为标准 LaTeX 发给 AI，并在排版菜单提供一键开关；
  - **原版 PDF 画布阅读器**：导入 `.pdf` 时自动在本地独立保存原始二进制资产，后端通过 HTTP `206 Partial Content` Range 分块流式读取；支持纯图像扫描版数学/古典著作 PDF 无缝导入；采用可见页 ±2 窗口懒渲染与离屏位图自动释放控制内存占用，支持自由缩放、跳页、夜间反色护眼与「原版画布 / 文本流」随时切换；
  - **多模态框选公式识图（双协议抽象）**：开启「框选公式识图」（或按住 `Alt` 键直接拖拽）即可高精度截取 PDF 页面中的公式、定理或图表，一键记图注或直接发送给支持多模态的 AI 模型（同时兼容 **Google Gemini 原生 `inlineData`** 与 **OpenAI Vision `image_url`** 协议）；框选区域按归一化坐标持久叠加在原页上，缩放不漂移，单击即可回溯对应图注或问答串。
- **多 AI 提供商管理与原著对照核译**：
  - 支持同时保存多个 API 提供商（内置 **Google Gemini 原生协议**、Google Gemini OpenAI 兼容、OpenCode Go、DeepSeek、OpenAI、OpenRouter、本地 Ollama 与自定义中转预设），支持一键测试连接与拉取各自模型列表；
  - 提问框内置提供商与模型快速切换器（阅读时随时秒切）及设置快捷入口，并支持全库备份自动脱敏全部提供商的 API Key；
  - 可自由增删自定义快捷提问条目；
  - 支持将汉译本与外文原著绑定，采用「前置序言过滤 + 章节序号对齐 + 手动指定原著章节」防序言偏移召回，并可展开查看邻段上下文；
  - 支持单书核心术语/译名表与独立本地全局读书记忆，提问时自动注入系统提示词；AI 回复支持一键沉淀为本段笔记或全局记忆。
- **VS Code 风格精读工作台**：
  - 左侧可调宽/可收纳三合一活动面板：可折叠多级目录树（自动高亮并定位当前段位）、全书正文全文搜索（带回跳栈 `Alt+←`）、单书术语表；
  - 支持左右双栏分屏对照阅读（独立选书、独立切章、可调分屏比例、搜索结果一键分屏打开）；
  - 全局快捷键支持录制自定义；
  - 内置局域网访问开关（`127.0.0.1` / `0.0.0.0`），方便同一 Wi-Fi 下的平板/手机浏览器同步阅读。
- **完整数据导入导出**：
  - 单书阅读包（`.moban.json`，含正文、笔记、跨段标注、AI 对话与术语表）；
  - 陪读笔记 Markdown 导出（`.md`）；
  - 全库一键备份/恢复（`.moban-backup.json`，默认脱敏不含 API Key，恢复前自动生成本地 `.bak` 快照）。

## 快速开始

### 环境要求
- Node.js `>= 22.16`（推荐 Node 24+，内置 `node:sqlite`）

### 本地开发与运行
```bash
npm install
cp .env.example .env.local   # 填写你的 OpenAI-Compatible API 配置（也可在应用内设置）

# 启动 Electron 桌面应用
npm run desktop

# 或启动纯 Web 服务（默认 http://127.0.0.1:3847）
npm run build
npm run start
```

### 打包 Windows 便携版
```bash
npm run dist:portable
```
输出产物位于 `release/` 目录（绿色免安装目录 `win-unpacked/` 与单文件便携版 `.exe`）。

### 测试与构建检查
```bash
npm test
npm run build
```

## 数据安全与隐私
- `.env.local`、本地 SQLite 数据库（`data/`）与构建产物（`dist/`、`dist-electron/`、`release/`）均已加入 `.gitignore`，不会随代码提交。
- 桌面端数据默认存储在系统用户数据目录，若在程序同级目录放置空的 `portable.flag` 文件可切换为同级 `data/` 便携模式。
