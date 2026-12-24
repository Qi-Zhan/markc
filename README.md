# markc

面向技术教程、长篇笔记、研究文档与教学幻灯片的 Markdown 编译工具。写一份扩展 Markdown 源文件，同时生成**交互式静态网站 / 网页幻灯片**和**纯净标准 Markdown**，并在构建期拦截断链、失效引用和过期代码片段。

- **在线演示（Slides）**：[qi-zhan.github.io/markc](https://qi-zhan.github.io/markc/)（由本仓库 [`examples/slides/`](examples/slides/) 直接编译部署）
- **长篇实战示例**：[从零开始的 AI Infra](https://qi-zhan.github.io/ai-infra-from-zero-notes/)

## 核心特性

- **双端输出**：一次构建同时输出 `dist/web/`（亮暗色自适应、KaTeX 数学公式、Shiki 代码高亮、悬浮预览卡、目录与章节导航）和 `dist/raw/`（自定义语法自动降级为标准 Markdown 与静态图片，方便同步到 GitHub、知乎、公众号等平台）。
- **源码防漂移嵌入**：用 `::code[@repo/file#region]` 直接从代码仓库按标记抽取真实源码，支持 `focus` 折叠次要行；源码改动自动同步，标记缺失时构建报错。
- **跨文档引用与 BibTeX 文献**：支持同篇和跨篇引用标题、代码块、算法行（`:ref[...]`）与 BibTeX 论文（`:cite[...]`），构建期静态检查所有引用，网页端悬停直接弹出预览卡。
- **数据图表、交互架构图与小组件**：
  - `:::chart`：直接读取 CSV 在构建期生成内联矢量图表（`line`、`step-line`、`bar`、`bar-stack`、`scatter`、`roofline`，支持分面、端标签、标注与对数刻度），网页端支持悬停读数，Raw 导出自动落盘为静态 SVG/图片。
  - `::diagram`：内联 SVG 架构图，自适应亮暗色主题，支持点击模块跳章节（`data-markc-ref`）以及悬停/键盘聚焦**对照高亮**（`data-markc-sync`）。
  - `::widget`：挂载自定义前端交互模块，并在 Raw 导出时降级为静态回退图。
- **网页幻灯片（`layout: slides`）**：在文档 frontmatter 或 `site.layout` 开启后，用 `---` 分页、`::pause` 逐段步进、`::columns` / `::col` 多栏排版与 `:::notes` 演讲者备注，直接继承代码切片、伪代码、图表、SVG 联动与引用校验，内置总览网格（`O`）、讲稿阅读视图（`V`）、快捷键提示（`?`）与 16:9 打印导出 PDF。
- **技术写作专用块**：LaTeX booktabs 风格伪代码（`:::algorithm`，支持行级引用与行尾跳转）、9 种语义提示框（`:::insight`、`:::note`、`:::tip`、`:::important`、`:::warning`、`:::caution`、`:::question`、`:::hardware`、`:::construction`）、多栏布局（`::columns` / `::col`）以及通用折叠块（`:::fold`）。
- **零断链校验与热重载预览**：`markc check` 在不写盘的情况下校验全部文档与引用；`markc serve` 监听正文、图片、CSV 以及被引用的源码仓库文件，保存即自动重建并刷新浏览器。

## 快速开始

### 1. 安装 CLI

推荐使用 Node.js 22.14 或更高版本和 pnpm。

```bash
pnpm install
pnpm link --global
```

### 2. 添加配置文件

在你的文档目录根目录创建 `markc.config.ts`（也支持 `.mjs` / `.js` / `.json`，无需安装 `node_modules` 或任何 import）：

```ts
export default {
  site: {
    title: "我的技术笔记",
    githubRepo: "owner/repo", // 可选：顶栏显示 GitHub 图标（支持 owner/repo 或完整 HTTPS URL）
  },
  docs: ["00.md", "01.md"], // 支持文件列表、目录路径或 glob（如 "docs/**/*.md"）
  repos: { infra: "./repo" }, // 可选：供 ::code 引用的源码仓库映射
  bib: "references.bib", // 可选：BibTeX 参考文献文件
  assets: "assets", // 可选：静态资源目录（图片、SVG、CSV 等）
  outDir: "./dist",
};
```

### 3. 运行命令

```bash
markc serve              # 启动本地预览（默认 http://127.0.0.1:8766/），保存自动刷新
markc serve --port 9000  # 指定预览端口
markc serve --host 0.0.0.0 --port 9000  # 监听所有 IPv4 网卡，供局域网设备预览
markc check              # 静态校验全部文档（悬空引用 / 缺失代码标记 / 未知指令均非零退出）
markc build              # 完整构建，输出到 outDir
```

默认仅本机可访问。`--host` 接受主机名、IPv4 或 IPv6 地址（如 `::1`）。预览服务没有登录验证，请只在可信网络使用 `0.0.0.0`，其他设备通过这台电脑的局域网 IP 和指定端口访问。

也可以显式指定配置文件路径：`markc build path/to/markc.config.ts`。

构建完成后会在 `outDir`（默认 `dist/`）生成三份产物：

- `dist/web/`：可直接部署的交互式静态站点（入口为 `index.html`）。
- `dist/raw/`：降级后的标准 Markdown 及配套静态资源。
- `dist/ir/`：结构化中间产物与全局符号表 `xref.json`。

这三个目录由 markc 整体替换，请将源文件放在目录外。构建会检查输入路径和目录内的 `.markc-output` 标记。首次升级时，完整的旧版产物会备份到终端提示的 `.markc-build-*` 目录。遇到无法识别的非空目录时，构建会停止。

Markdown 图片和下载链接按所在章节的路径解析。`::diagram`、`::widget` 和图表的 `fallback` 按项目根目录解析。请把下载文件和组件依赖放入 `assets` 配置的目录。

> 预览服务会跟踪正文、配图、图表 CSV 以及正文中引用的代码文件；构建失败时终端打印原因，浏览器保留上一次成功的页面。修改 `markc.config.*` 后需要重启 `markc serve`。

## 写作语法速查

### 标题锚点、引用与文献

```markdown
## 1. 注意力机制 {#attention}

详见 :ref[attention] 或跨篇引用 :ref[KV Cache 分析]{to="05#kv-cache"}，
原始论文见 :cite[vaswani2017attention]。
```

### 从真实仓库嵌入源码

先在源码中用 `# @region: name` / `# @endregion: name`（C/C++/JS/TS 用 `//`）标记片段，然后在文档中引用：

```markdown
::code[@infra/qwen3/model.py#rmsnorm]{id="code-rmsnorm"}
::code[@infra/qwen3/model.py#gqa_attention]{id="code-gqa" focus="core"}
```

指定 `focus` 时，只默认展开对应的嵌套子区域，其余行可点击展开。

### 内联 SVG 架构图与对照高亮

```markdown
::diagram[assets/qwen3-arch.svg]{id="fig-arch" title="架构对比"}

见:ref[架构图]{to="fig-arch"}。
```

- **点击跳转**：在 SVG 元素上添加 `data-markc-ref="rmsnorm"`，构建期自动校验目标存在性，网页端点击即可跳转到对应章节。
- **对照高亮**：给对应的模块加上相同的 `data-markc-sync` 组名（如 `<g data-markc-sync="embedding" tabindex="0">…</g>`）。悬停或用 `Tab` 聚焦任一模块时，同组模块会一起高亮；支持一对多，一个模块兼具多重角色时可用空格列出多个组名。每张图默认独立，如需跨图或与正文/表格联动，在共同外层容器上添加 `data-markc-sync-scope` 即可。

### CSV 数据图表

```markdown
:::chart{id="bench" mark="line" src="data/bench.csv" x="seq_len" y="tflops" series="impl" endLabels="true" yLabel="TFLOP/s"}
:::
```

- 支持的 `mark`：`line`、`step-line`、`bar`、`bar-stack`、`scatter`、`roofline`。
- 常用属性：`x`、`y`、`series`、`facet`、`xLabel`、`yLabel`、`yScale="log"`（使用对数轴建议在 `yLabel` 中注明）、`endLabels="true"`（折线尾直接标出系列名与末值）。
- 构建会校验横纵轴和显式指定的列名。横轴、分组及分面字段每行都要有值。
- CSV 中若包含 `annotate`、`target`、`note` 列，会自动生成标注文字、点击跳转与悬停说明。

### 伪代码算法

```markdown
:::algorithm{id="alg-fa2" title="FlashAttention-2 Forward"}
Input: $Q, K, V \in \mathbb{R}^{S \times D}$
for $i = 1$ to $T_r$ do -> tiling-section
  Compute $S_{ij} = Q_i K_j^{\mathsf T}$
end for
:::
```

每一行自动注册为 `#alg-fa2:L<行号>` 符号，可在正文中用 `:ref[alg-fa2:L3]` 精确引用；行尾的 `-> target` 支持点击跳转到对应小节。

### 提示框与折叠块

```markdown
:::insight[为什么使用 Pre-Norm？]
梯度可以直接沿残差主干反向传播。
:::

:::fold[展开查看完整推导]{id="proof-1"}
这里可以放正文、公式、表格、代码块或图表。
:::
```

如果别处 `:ref[proof-1]` 指向某个折叠块，跳转时会自动展开。

### 自定义交互组件

```markdown
::widget[assets/demo.js]{id="fig-demo" fallback="assets/demo.svg" title="交互演示"}
```

网页端加载 `assets/demo.js` 挂载交互界面，Raw Markdown 导出自动降级为 `fallback` 静态图。

### 多栏布局

普通文档和幻灯片都支持分栏。用 `::columns` 开始，`::col` 换到下一栏，`::endcolumns` 恢复通栏。每个指令单独占一行。栏内可直接写代码块、算法、提示框和图表。

```markdown
::columns{ratio="3:2" gap="24px" class="comparison"}

左栏介绍算法。

::col{class="example"}

:::tip[实现提示]
右栏给出实现细节。
:::

::endcolumns

这里恢复通栏。
```

`ratio` 按列数指定宽度比例，默认等分。`gap` 设置栏间距。`::columns` 上的 `class` 作用于整组，`::col` 上的 `class` 作用于接下来的那一栏。给首栏加样式时，可在 `::columns` 后紧接 `::col{class="left"}`。

普通文档必须显式闭合分栏。一个页面可以放置多组分栏，每组独立书写，禁止嵌套。导出 Raw Markdown 时，各栏按原始顺序展开。

### 网页幻灯片（Slides）

在单篇文档的 frontmatter 中声明 `layout: slides`（或在 `site.layout` 中全局启用），即可将一篇文档编译为 16:9 交互式演示文稿，同时照常输出讲稿级 Raw Markdown：

```markdown
---
title: 我的技术分享
subtitle: 基于 markc 编写
author: 张三
layout: slides
---

# 封面主标题

---

## 第一页 {#slide-1}

默认内容会立即显示。

::pause

按方向键或空格逐步揭示后续段落。

:::notes
演讲者备注（演示时按 N 展开）。
:::

---

## 左右对照

左栏写算法。

::col{ratio="3:2" gap="24px" class="example"}

右栏写实现。
```

Slide 在页尾自动结束分栏。整页分栏时，直接在各栏之间写 `::col`，页首的 `##` 标题保持通栏。首个 `::col` 的 `ratio` 和 `gap` 作用于整组，`class` 作用于该标记之后的一栏。需要通栏导语时，在导语后写 `::columns`。需要通栏结尾时，在结尾前写 `::endcolumns`。

- **分页与分割线**：`---` 表示换页，页内普通分割线使用 `***`；支持 `::slide{layout="section|center|content"}` 手动覆盖版式。
- **常用快捷键**：`←` / `→` / `Space` 步进与翻页，`Shift+←/→` 整页快进，数字键 + `Enter` 直达页码，`O` 总览网格，`V` 讲稿阅读视图，`N` 备注，`F` 全屏，`B` 黑屏，`?` 快捷键面板。
- 完整演示源码见 [`examples/slides/`](examples/slides/)，可在本地运行 `pnpm cli serve examples/slides/markc.config.ts` 预览。

### 图引用

给 `::diagram` 或 `::widget` 加上 `id` 后，可以用 `:ref[上图]{to="fig-demo"}` 引用，也可以用 `:ref[架构图]{to="model#fig-arch"}` 跨章引用。

悬停时，视口内的图会原地高亮，离屏或跨章的图会显示缩略图。单击引用打开静态大图，按 Esc 或点弹窗外关闭，选择「跳转到原图」回到正文。交互组件只在正文运行，没有 `fallback` 时直接跳转。Raw Markdown 保留图锚点，没配静态图的组件用文字占位。

## 配置项参考

| 字段 | 必填 | 说明 |
|---|:---:|---|
| `docs` | 是 | Markdown 入口：单个路径、文件数组、目录路径、glob 模式，或分卷/分组数组（`{ title, description?, docs }[]`，可与普通路径混用） |
| `site` | 否 | 站点信息：`title`、`brand`、`favicon`、`githubRepo`、`index`（`"list"` \| `"first"`）、`layout`（`"doc"` \| `"slides"`，默认 `"doc"`）、`lang`（默认 `"zh-CN"`） |
| `repos` | 否 | 源码仓库别名映射，如 `{ infra: "../my-repo" }`，供 `::code[@infra/...]` 使用 |
| `bib` | 否 | BibTeX 文件路径，供 `:cite[...]` 解析并在文末生成参考文献 |
| `assets` | 否 | 静态资源目录（字符串或数组），原样复制到 `dist/web/` 与 `dist/raw/` |
| `baseUrl` | 否 | Raw Markdown 导出时用于拼接跨文档链接的公共前缀 URL |
| `outDir` | 否 | 构建输出目录，默认 `"dist"` |
| `plugins` | 否 | 自定义插件列表，默认启用全部内置插件 |

## 扩展插件与本地开发

内置能力全部通过统一的 `DocPlugin` 接口实现（见 [`core/types.ts`](core/types.ts) 与 [`plugins/`](plugins/index.ts)），每个插件按需实现 `collect`、`resolve`、`transformWeb`、`transformRaw` 钩子。自定义插件读取外部文件前可调用 `ctx.watchFile?.(absolutePath)`，使 `markc serve` 自动跟踪变更。

```bash
pnpm typecheck   # TypeScript 严格类型检查
pnpm test        # 运行单元测试
```
