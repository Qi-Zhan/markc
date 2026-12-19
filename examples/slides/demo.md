---
id: markc-slides-demo
title: markc · 技术写作与交互式 Slide 编译器
layout: slides
subtitle: 写一份扩展 Markdown，同时生成交互式网页、16:9 Slide 与便携标准 Markdown
author:
  name: Qi Zhan
  url: https://github.com/Qi-Zhan/markc
date: 2026-12-19
---

# markc

> 按 `→` / `Space` 翻页 · `O` 总览 · `V` 讲义阅读 · `?` 全部快捷键

---

## 为什么做 markc？

写技术书和做技术分享时，常见工具总有割裂：

- **PowerPoint / Keynote**：调公式、贴代码、同步源码仓库极其痛苦
- **传统文档 / Slide 框架**：无法在构建期校验断链、引用和过期代码，也没法一键导出知乎/GitHub 友好的标准 Markdown

::pause

在 `markc` 里，一篇文档只需加上 `layout: slides`：

- **零前端框架依赖**：编译期完成 KaTeX、Shiki、SVG 图表与引用静态校验
- **单源多端**：同一份源码仓、BibTeX 与图表，同时服务技术书、网页 Slide 与讲稿导出
- **演示与阅读合一**：支持 16:9 演示、流式讲义阅读（`V`）与 16:9 PDF 导出

:::notes
开场强调「一份源码，零复制粘贴」：写完技术章节，做分享直接引用同一份 repos、bib 和 assets。
:::

---

# 四个极简语法原语

> 其余全部是标准 Markdown 与 markc 通用指令

---

## 分页、步进与多列布局

::columns{ratio="1:1"}

### 写法

```markdown
---
## 左右对照

::columns{ratio="3:2"}
左栏内容
::col
右栏内容
::endcolumns

::pause
按一下再显示这段通栏内容。

:::notes
演讲者备注（按 N 开关）
:::
```

::col

### 自动版式

- 含 `# H1` 的页自动居中排成**封面 / 章节过渡页**
- 以 `## H2` 开头的页自动置顶标题 + 紫线底边
- 需要居中金句或大图时，写 `::slide{layout="center"}`

:::tip[普通文章同样可用]
普通文档用 `::endcolumns` 收尾。幻灯片翻页时自动收尾，整页分栏只需在两栏之间写 `::col`。
:::

::endcolumns

---

## 实时代码切片与行级高亮

直接从真实源码仓切入，绝不手贴过期代码；把鼠标移到 :ref[单趟归约]{to="code-softmax:pass1"} 或 :ref[归一化输出]{to="code-softmax:pass2"} 上试试：

::columns{ratio="3:2"}

::code[@demo/softmax.py#online_softmax]{id="code-softmax"}

::col

### 编译期防漂移

- 源码改动后 `markc serve` **自动重编并停在当前页**
- 子区域 `:ref` 在 Slide 内直接原位高亮对应代码行
- 代码块内置横向滚动，双栏下不会撑破画布

---

## 算法伪代码、数学公式与跨页跳转

:::algorithm{id="alg-online-softmax" title="Algorithm 1: Online Softmax"}
```text
Input: $x \in \mathbb{R}^{S}$
$m_0 \leftarrow -\infty,\ \ell_0 \leftarrow 0$
for $k = 1 \dots S$ do
  $m_k \leftarrow \max(m_{k-1}, x_k)$ -> code-softmax:pass1
  $\ell_k \leftarrow \ell_{k-1} e^{m_{k-1} - m_k} + e^{x_k - m_k}$ -> code-softmax:pass1
end for
return $e^{x - m_S} / \ell_S$ -> code-softmax:pass2
```
:::

::col{ratio="11:9"}

### 跨页符号联动

核心修正因子把旧分母重缩放到新最大值基准：

$$
\ell_k = \ell_{k-1} \cdot e^{m_{k-1} - m_k} + e^{x_k - m_k}
$$

- **试试点击左侧第 4、5、7 行**：直接跨页跳回源码并高亮对应实现
- 论文引用如 **FlashAttention-2**:cite[dao2023fa2] 与 **Triton**:cite[tillet2019triton]，点击直达末页参考文献

---

## 单源双端：悬停对照高亮（`::diagram`）

把鼠标移到任意模块上，对应三列会自动同步高亮；**点击任意模块可直接跨页跳到对应演示页**：

::diagram[assets/dual-output-sync.svg]{id="diag-dual-output"}

---

## 构建期数据图表（`:::chart`） {#slide-chart}

只需维护一份纯文本 CSV，`markc` 在编译期生成深浅色自适应矢量图；把鼠标移到折线节点上查看读数：

:::chart{id="demo-gemm" mark="line" src="data/perf.csv" x="step" y="tflops" xLabel="优化步骤 (step)" yLabel="TFLOP/s" baseline="244.1" baselineLabel="cuBLAS" title="单卡 A800 GEMM 逐步优化吞吐演进（示例数据）"}
:::

---

## 内嵌交互式动画（`::widget`）

Slide 里不需要录屏或 GIF——直接挂载原生动画组件，**点击任意节点或下方按钮**现场边讲边演：

::widget[assets/pipeline-demo.js]{fallback="assets/pipeline-demo.svg" title="点击方框节点或「下一步 / 自动播放」，演示 markc 三层编译管线"}

---

## 快捷键与三种交付形态

| 快捷键 | 功能 |
| :--- | :--- |
| `→` / `←` / `Space` / `hjkl` | 翻页与推进 `::pause` |
| `Shift + ← / →` | 跳过步进直接切页 |
| `数字 + Enter` | 直达指定页码（Q&A 利器） |
| `O` / `Esc` | 总览网格（支持方向键 + 回车） |
| `V` | **演示模式 ↔ 讲义阅读模式** |
| `F` / `B` / `N` / `?` | 全屏 / 黑屏 / 备注 / 帮助 |

::col

### 一份源码，三种交付

1. **网页演示**：16:9 居中缩放画布，方向滑动过渡，支持触控与暗色模式
2. **讲义阅读 & PDF**：按 `V` 垂直铺开支持 `Cmd+F` 搜索，`Cmd+P` 直接出 16:9 PDF
3. **便携 Raw Markdown**：`dist/raw` 自动降级为 GitHub / 知乎可直接渲染的标准 Markdown

---

## 开始使用 markc

### 三步跑起来

```bash
git clone https://github.com/Qi-Zhan/markc.git
cd markc && pnpm install && pnpm link --global

# 在任意文档目录运行（frontmatter 加 layout: slides）
markc serve
```

::col{ratio="11:9"}

### 真实项目与源码

- **开源仓库**：[github.com/Qi-Zhan/markc](https://github.com/Qi-Zhan/markc)
- **实战全书**：[从零开始的 AI Infra](https://qi-zhan.github.io/ai-infra-from-zero-notes/)（完整技术书 + 源码切片 + 互动动画）
- **本页源码**：`examples/slides/demo.md`
