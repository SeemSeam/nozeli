
# Nozeli <img src="apps/desktop/assets/brand/nozeli-small-icon.png" width="32" height="32" alt="" align="absmiddle">

**在本地文档里阅读、批注，与 AI 协作编辑。** 选中一句话就能在原处提问。需要核对整份文稿时，把任务交给后台 Agent，再对照报告和文件差异决定是否采纳。

**[下载 Beta.13 · Linux / macOS / Windows](#下载与升级)**　·　[快速上手](#快速上手)　·　[用户指南](docs/user-guide.md)　·　[开发说明](apps/desktop/README.md)

![Nozeli 中的月报审阅：对照趋势图，给「较上月提升了 5%」添加本地备注](docs/images/workspace.png)

*Beta.13 实拍 · 示例月报中，转化率从 20% 升到 25%。「提升了 5%」写对了吗？*

## 从原文到交付报告

### 在原文旁边留下一条批注

选中「较上月提升了 5%」，写下「相差 5 个百分点，相对增幅是 25%」。**保存批注不会派工。** 如果想和 AI 讨论，也可以选中文字或框选 PDF 图表，直接问「这里该用哪种说法？」发送时，Nozeli 会保留引用内容和版本，改稿后仍能回看当时的依据。

### 自己改一句，让 Agent 核对全文

拖动标签分屏，一边看数据表，一边改月报。改好这一句后，可以把其余段落交给后台核对：

> 对照数据表，检查月报里所有转化率变化。逐项列出原值、现值和计算依据，只修改表述有误的句子。找不到来源的数字请标出来，不要猜。

前台 Agent 继续和你讨论，主控分派任务，后台专家（Worker）负责核对和修订。你可以接着编辑其他章节，不必等任务结束。

### 对照报告，决定是否采纳

1. 从**待办**打开 HTML 交付报告，核对每个数字的来源和计算依据。
2. 在报告末尾点**查看差异**，对照提交时的原文和候选稿。若还缺依据，点**追加讨论**，让原 Worker 补上数据表中的行号。
3. 审阅新版后，选择**采纳并结束**或丢弃。接受处理方案不等于采纳最终成果；采纳前，后台候选稿不会写回原文件。

## 快速上手

1. **打开本地项目目录。** 首次启动可选「稍后设置，继续阅读」。阅读、批注和编辑本地文档无需配置模型。
2. **找到原文。** 按 `Ctrl/Cmd+Shift+F` 搜索关键词（图中为「访客转化率」），同时查找文件名、路径、标签备注和正文。点击正文匹配项跳到原文；只记得文件名或路径时，用 `Ctrl/Cmd+P` 快速打开。
3. **试一次协作。** 在设置中配置自己的 AI 源和前台、主控、Worker 的默认模型。选一段文字发送讨论，或把要求和材料直接提交到后台，再从待办审阅结果。

![在项目中搜索「访客转化率」，打开统计口径文档，对照两个月的访客数和注册数](docs/images/search.png)

搜索优先使用尚未保存的编辑内容，不会因此自动保存或发送文件。PDF、DOCX、PPTX 和 XLSX 的正文在本地提取；若提示搜索覆盖不全，请先查看哪些文件未能检索。[搜索选项与限制](docs/user-guide.md#项目文件和文件内搜索)

## 下载与升级

**[v0.1.0-beta.13 预发行版](https://github.com/SeemSeam/nozeli/releases/tag/v0.1.0-beta.13)** · [SHA-256 校验和](https://github.com/SeemSeam/nozeli/releases/download/v0.1.0-beta.13/SHA256SUMS.txt) · [更新日志](CHANGELOG.md)

| 平台 | 下载 | 安装与升级 | 运行须知 |
| --- | --- | --- | --- |
| **Linux x64** | [TAR.GZ](https://github.com/SeemSeam/nozeli/releases/download/v0.1.0-beta.13/Nozeli-0.1.0-beta.13-linux-x64.tar.gz) | [中文说明](https://github.com/SeemSeam/nozeli/releases/download/v0.1.0-beta.13/USAGE.zh-CN.md) | 完整解压到新的用户私有目录 |
| **macOS arm64** | [ZIP](https://github.com/SeemSeam/nozeli/releases/download/v0.1.0-beta.13/Nozeli-0.1.0-beta.13-macos-arm64.zip) | [中文说明](https://github.com/SeemSeam/nozeli/releases/download/v0.1.0-beta.13/USAGE-macos.zh-CN.md) | Apple Silicon；仅 ad-hoc 签名，无 Developer ID，未经公证 |
| **Windows x64** | [ZIP](https://github.com/SeemSeam/nozeli/releases/download/v0.1.0-beta.13/Nozeli-0.1.0-beta.13-windows-x64.zip) | [中文说明](https://github.com/SeemSeam/nozeli/releases/download/v0.1.0-beta.13/USAGE-windows.zh-CN.md) | 未做 Authenticode 签名；直接运行解压的 EXE 不算安装 |

下载后请核对 SHA-256。**校验和不能替代发行者签名。** Gatekeeper 或 SmartScreen 可能阻止运行，请勿关闭系统安全保护。

**升级前先看当前版本和安装位置。** 本版入口是「设置 → 版本与更新」，Beta.12 在「设置 → 关于与帮助 → 应用更新」。手动升级请先保存、正常退出并保留旧版，不要覆盖运行中的程序。

<details>
<summary>哪些安装可以自动升级？何时重启和回退？</summary>

稳定通道不接收本次 Beta，源码运行只检查更新，不自动替换。能否自动升级取决于正在运行的旧版是否已有更新器，以及安装目录是否符合要求。

- **Linux x64**：用户级安装或便携目录须有有效安装标记，并通过归属与写入权限检查。用户级安装的 `current` 须指向运行版本，便携目录须有可执行的 `AppRun`。
- **macOS arm64**：Beta.7 及更早版本须先手动安装完整的 `Nozeli.app`。自动更新仅支持本人拥有、可安全写入且能同卷交换的本地应用包，例如 `~/Applications` 下的应用。
- **Windows x64**：Beta.10 只能检查更新，不能自动升至 Beta.11，须按说明手动升级或独立安装。只有从已登记且带 `native-windows-health-v1` 的原生安装入口启动，才能接收后续自动更新。

启用自动更新后，程序会在整包校验通过、没有未保存输入或草稿、没有在途或排队任务且系统空闲时重启。「安装并重启」只跳过空闲等待。若新版本启动健康检查失败，只回退程序，不回退项目文件、配置或会话。

</details>

**分发审计未完成。** 以下六项均未签收：SuperDoc/PPTist 对应源码、Git 对应源码及通告、私有 OMP 对应源码及 Bun 通告、Electron/Chromium 通告、PPTist 传递依赖、Pi 运行时来源与依赖闭包。

2026-12-15，用户在获知上述缺口后，仅授权 `v0.1.0-beta.13` 三平台公开 Beta 预发行例外。`--public` 检查仍阻断。例外不构成合规认证，不适用于其他版本，本版不标记为 stable 或 latest。详见[发布说明](docs/release.md)。

## 文档与贡献

- [项目文档](docs/README.md) · [能力边界](docs/status.md) · [阅读与协作原则](docs/principles.md) · [Pi 整合](docs/pi-integration-execution.md)
- [贡献指南](CONTRIBUTING.md) · [行为准则](CODE_OF_CONDUCT.md) · [测试说明](docs/testing.md) · [CI](https://github.com/SeemSeam/nozeli/actions/workflows/ci.yml)
- 安全漏洞请按[安全政策](SECURITY.md)私下报告，勿公开张贴。

## 开源许可

Nozeli 自有代码采用 **[AGPL-3.0-only](LICENSE)**。第三方组件保留原许可证，见[来源与许可](apps/desktop/SOURCES.md)与机器可读[合规清单](apps/desktop/compliance-inventory.json)。源码开放不代表全部第三方二进制分发义务已完成，公开预发布不改变该边界。

<details>
<summary>Nozeli 项目标识</summary>

![Nozeli 标识](apps/desktop/assets/brand/nozeli-paired-tabs-logo.png)

</details>

## Thanks

<details>
<summary>感谢以下开源项目及其贡献者</summary>

- 桌面与运行时：[Electron](https://github.com/electron/electron)、[Chromium](https://www.chromium.org/)、[oh-my-pi](https://github.com/can1357/oh-my-pi)、[Bun](https://github.com/oven-sh/bun)。
- 阅读与编辑：[PDF.js](https://github.com/mozilla/pdf.js)、[Monaco](https://github.com/microsoft/monaco-editor)、[CodeMirror](https://codemirror.net/)、[Lezer](https://lezer.codemirror.net/)、[Shiki](https://github.com/shikijs/shiki)、[KaTeX](https://github.com/KaTeX/KaTeX)。
- Office：[SuperDoc](https://github.com/superdoc-dev/superdoc)、[PPTist](https://github.com/pipipi-pikachu/PPTist)、[Fortune Sheet](https://github.com/ruilisi/fortune-sheet)、[ExcelJS](https://github.com/exceljs/exceljs)、[JSZip](https://github.com/Stuk/jszip)、[word-extractor](https://github.com/morungos/node-word-extractor)。
- 报告与结构图：[Archify 离线静态渲染](apps/desktop/src/agents/managed/archify-vendor/SOURCES.json)（MIT；原作者 tt-a1i 与 Cocoon AI，详见[保留的许可证](apps/desktop/src/agents/managed/archify-vendor/LICENSE)）、[Simple Icons](https://simpleicons.org/)（内置图标路径，CC0；商标权不在许可范围内）。
- 界面与终端：[React](https://github.com/facebook/react)、[xterm.js](https://github.com/xtermjs/xterm.js)、[node-pty](https://github.com/microsoft/node-pty)、[Lucide](https://github.com/lucide-icons/lucide)、[Feather](https://github.com/feathericons/feather)、[IconPark](https://github.com/bytedance/IconPark)、[Font Awesome](https://github.com/FortAwesome/Font-Awesome)。
- 文件与工具：[Git](https://git-scm.com/)、[dugite](https://github.com/desktop/dugite)、[dugite-native](https://github.com/desktop/dugite-native)、[Git LFS](https://github.com/git-lfs/git-lfs)、[Git Credential Manager](https://github.com/git-ecosystem/git-credential-manager)、[xmldom](https://github.com/xmldom/xmldom)、[image-size](https://github.com/image-size/image-size)、[YAML](https://github.com/eemeli/yaml)、[ws](https://github.com/websockets/ws)。
- 开发：[TypeScript](https://github.com/microsoft/TypeScript)、[TypeScript Language Server](https://github.com/typescript-language-server/typescript-language-server)、[VS Code Language Server Node](https://github.com/microsoft/vscode-languageserver-node)、[Prettier](https://github.com/prettier/prettier)、[esbuild](https://github.com/evanw/esbuild)、[electron/rebuild](https://github.com/electron/rebuild)、[Puppeteer](https://github.com/puppeteer/puppeteer)。
- 可选工具：[bubblewrap](https://github.com/containers/bubblewrap)、[TeX Live](https://tug.org/texlive/)、[latexmk](https://ctan.org/pkg/latexmk)、[Tectonic](https://github.com/tectonic-typesetting/tectonic)、[TexLab](https://github.com/latex-lsp/texlab)、[SyncTeX](https://github.com/jlaurens/synctex)。

</details>
