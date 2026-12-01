# markc — A Two-Pass Markdown Document Compiler

`markc` 是面向技术教程与互动笔记的轻量文档编译器。核心思路来自经典编译器：**单文件解析 + 多文件 Linker（全局符号表）+ Plugin 扩展 + 双后端发射（交互 Web / 纯净 Raw Markdown）**。

## 安装为全局 CLI

```bash
pnpm install
pnpm link --global
```

## 在任意笔记目录使用（零 import 配置）

在你的内容仓库根目录放一个 `markc.config.ts`（或 `markc.config.json`），无需安装 `node_modules`：

```ts
export default {
  site: { githubRepo: "owner/repo" }, // 可选，顶栏显示 GitHub 图标，也可填完整仓库 HTTPS 链接
  docs: ["00.md", "01.md"], // 也支持目录或 glob，如 "docs/**/*.md"
  bib: "references.bib",    // 可选
  assets: "assets",         // 可选：静态图片目录
  repos: { infra: "./repo" },
  outDir: "./dist",
};
```

然后直接运行：

```bash
markc check   # 静态校验全部文档（悬空引用 / 缺失代码标记 / 未知指令直接非零退出）
markc build   # 生成 dist/ir/ + dist/raw/ + dist/web/
markc serve   # 在 http://127.0.0.1:8766/ 预览，保存后自动重建并刷新当前页
```

可用 `markc serve --port 9000` 更换端口，用 Ctrl+C 停止服务。正文、配图、图表数据和正文引用的源码文件都会触发刷新。构建出错时，终端会显示原因，浏览器保留上一次成功的页面。修改 `markc.config.*` 后需重启服务。自定义插件读取额外文件时，可在读取前调用 `ctx.watchFile?.(absolutePath)`，让预览跟踪该文件。

## 对照高亮

在 `::diagram` 的 SVG 中给对应的模块加上相同的 `data-markc-sync`。例如，左右两侧的词嵌入模块都标为 `<g data-markc-sync="embedding" tabindex="0">…</g>`。悬停或用 Tab 聚焦任一模块，同组模块会一起高亮。同一个组可以有多个对应块。一个模块兼具两种作用时，可以用空格列出两个组名。已有的引用和数据点仍按原规则显示悬浮卡片，点击引用可跳到正文。若希望一个框里的文字始终一起高亮，把 `data-markc-sync` 标在外层组上即可。

每张图默认独立。要联动 HTML 文字、表格或多张图，可在共同的外层元素上加 `data-markc-sync-scope`，并在各处复用同一组名。嵌套的显式范围各自独立。

## 代码结构

1. **[`core/types.ts`](core/types.ts)**：内核边界（`SymbolEntry`、`DocPlugin`、`WebPageIR`、`UserMarkcConfig`）。
2. **[`core/symbols.ts`](core/symbols.ts)**：带命名空间（`docId#localId`）的全局符号表。
3. **[`core/compiler.ts`](core/compiler.ts)**：两阶段编译器主循环（`init → Pass 1 Collect → Pass 2 Linker Resolve → Web/Raw 双后端`）。
4. **`plugins/`**（全部只实现 `DocPlugin` 接口，互不耦合）：
   - [`headings.ts`](plugins/headings.ts)：标题自动注册符号 + 首段摘要，支持 `{#id}`。
   - [`toc.ts`](plugins/toc.ts)：独立可选目录插件，支持公式渲染。
   - [`ref.ts`](plugins/ref.ts)：`:ref[step22]` / `:ref[model#kv-cache]` 同篇与跨篇引用。
   - [`bib.ts`](plugins/bib.ts)：标准 BibTeX 解析，`:cite[key]` Hover 论文卡片 + 文末参考文献。
   - [`callout.ts`](plugins/callout.ts)：9 种图标 Callout（`insight` / `note` / `tip` / `important` / `warning` / `caution` / `question` / `hardware` / `construction`）。
   - [`code-ref.ts`](plugins/code-ref.ts) & [`fenced-code.ts`](plugins/fenced-code.ts)：`::code[@repo/file#region]` 防漂移抽取源码 + Shiki 双主题构建期高亮。
   - [`algorithm.ts`](plugins/algorithm.ts)：LaTeX booktabs 风格 `:::algorithm`，支持行级符号 `#algId:L<k>`。
   - [`chart/`](plugins/chart/index.ts)：Observable Plot 构建期 SSR 内联 SVG 图表（支持 `MARK_REGISTRY` 与 `annotate` 标注），Raw 自动降级为静态 SVG 或图片。
   - 多系列折线图可用 `mark="line" series="series" endLabels="true"` 把系列名称和最后一个值写在线尾。网页可悬停读取每个采样值，窄屏会重新排版。若指定 `yScale="log"`，请在 `yLabel` 中注明对数刻度。
5. **[`runtime/bus.js`](runtime/bus.js)**（Layer 2 纯语义交互总线）：`preview` / `navigate` / `highlight`。
6. **[`web/render-site.ts`](web/render-site.ts) + [`web/shell.js`](web/shell.js) + [`web/theme.css`](web/theme.css)**（Layer 3 站点外观壳子）。

## 开发命令

```bash
pnpm typecheck   # TypeScript 严格类型检查
pnpm test        # 自包含单元测试套件
```
