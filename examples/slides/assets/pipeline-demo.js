// Interactive markc compiler pipeline animation widget for the Slides showcase deck.
const STAGES = [
  {
    id: "parse",
    label: "1. 解析 Markdown 与指令",
    detail: "一次 parse 生成统一 AST，同时保留原始偏移用于区分 --- 分页与代码切片。",
    activeNodes: ["src"],
    activeEdges: [],
  },
  {
    id: "check",
    label: "2. 符号表与零断链校验",
    detail: "所有插件（::code / :::algorithm / :::chart / :cite）在编译期完成符号注册与引用校验。",
    activeNodes: ["src", "core"],
    activeEdges: ["e1"],
  },
  {
    id: "slides",
    label: "3. 渲染 16:9 交互式 Slide",
    detail: "slidesPlugin 把顶层节点切成 <section> 舞台，零侵入复用全部组件与深浅色主题。",
    activeNodes: ["core", "out-slides"],
    activeEdges: ["e2-mid"],
  },
  {
    id: "multi",
    label: "4. 同步导出文档与讲稿",
    detail: "同一份编译器同时支持交互式技术书、网页 Slide（含讲义阅读视图）与便携 Raw Markdown。",
    activeNodes: ["core", "out-doc", "out-slides", "out-raw"],
    activeEdges: ["e2-top", "e2-mid", "e2-bot"],
  },
];

function mountWidget(fig) {
  const mount = fig.querySelector(".markc-widget-mount");
  if (!mount) return;

  let step = 0;
  let timer = null;

  mount.innerHTML = `
    <div class="mpd-wrap">
      <svg class="mpd-svg" viewBox="0 0 920 245" role="img" aria-label="markc compiler pipeline animation">
        <defs>
          <marker id="mpd-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M0,1 L9,5 L0,9 z" fill="currentColor"/>
          </marker>
        </defs>

        <g class="mpd-edge" data-edge="e1">
          <path d="M 235 122 L 345 122" marker-end="url(#mpd-arrow)"/>
          <circle class="mpd-pulse" r="5" cx="235" cy="122"/>
        </g>
        <g class="mpd-edge" data-edge="e2-top">
          <path d="M 575 122 C 625 122, 635 56, 682 56" marker-end="url(#mpd-arrow)"/>
        </g>
        <g class="mpd-edge" data-edge="e2-mid">
          <path d="M 575 122 L 682 122" marker-end="url(#mpd-arrow)"/>
        </g>
        <g class="mpd-edge" data-edge="e2-bot">
          <path d="M 575 122 C 625 122, 635 188, 682 188" marker-end="url(#mpd-arrow)"/>
        </g>

        <g class="mpd-node" data-node="src">
          <rect x="20" y="68" width="215" height="108" rx="12"/>
          <text class="mpd-title" x="127" y="114" text-anchor="middle">Markdown + 指令</text>
          <text class="mpd-sub" x="127" y="142" text-anchor="middle">--- · ::pause · ::code</text>
        </g>

        <g class="mpd-node" data-node="core">
          <rect x="352" y="68" width="223" height="108" rx="12"/>
          <text class="mpd-title" x="463" y="114" text-anchor="middle">Layer 1 编译器</text>
          <text class="mpd-sub" x="463" y="142" text-anchor="middle">AST · 符号表 · 13 插件</text>
        </g>

        <g class="mpd-node" data-node="out-doc">
          <rect x="690" y="28" width="210" height="56" rx="10"/>
          <text class="mpd-title-sm" x="795" y="62" text-anchor="middle">交互式技术书 / 笔记</text>
        </g>
        <g class="mpd-node" data-node="out-slides">
          <rect x="690" y="94" width="210" height="56" rx="10"/>
          <text class="mpd-title-sm" x="795" y="128" text-anchor="middle">16:9 网页 Slide</text>
        </g>
        <g class="mpd-node" data-node="out-raw">
          <rect x="690" y="160" width="210" height="56" rx="10"/>
          <text class="mpd-title-sm" x="795" y="194" text-anchor="middle">便携 Raw Markdown</text>
        </g>
      </svg>
      <div class="mpd-bar">
        <div class="mpd-info">
          <strong class="mpd-step-label"></strong>
          <span class="mpd-step-detail"></span>
        </div>
        <div class="mpd-controls">
          <button type="button" class="mpd-btn" data-act="prev">上一步</button>
          <button type="button" class="mpd-btn is-primary" data-act="play">自动播放</button>
          <button type="button" class="mpd-btn" data-act="next">下一步</button>
        </div>
      </div>
    </div>
  `;

  if (!document.getElementById("mpd-style")) {
    const style = document.createElement("style");
    style.id = "mpd-style";
    style.textContent = `
      .mpd-wrap { display: flex; flex-direction: column; gap: 14px; }
      .mpd-svg { width: 100%; height: auto; display: block; }
      .mpd-node { cursor: pointer; }
      .mpd-node rect {
        fill: var(--surface);
        stroke: var(--border-strong);
        stroke-width: 1.5;
        transition: fill 0.25s ease, stroke 0.25s ease, transform 0.25s ease;
      }
      .mpd-node:hover rect { stroke: var(--accent); }
      .mpd-node.is-on rect {
        fill: var(--accent-soft);
        stroke: var(--accent);
        stroke-width: 2.2;
      }
      .mpd-title { font-size: 17px; font-weight: 650; fill: var(--fg); }
      .mpd-title-sm { font-size: 15px; font-weight: 600; fill: var(--fg); }
      .mpd-sub { font-family: var(--font-mono); font-size: 12px; fill: var(--muted); }
      .mpd-node.is-on .mpd-title, .mpd-node.is-on .mpd-title-sm { fill: var(--accent); }
      .mpd-edge { color: var(--border-strong); transition: color 0.25s ease; }
      .mpd-edge path { fill: none; stroke: currentColor; stroke-width: 2; }
      .mpd-edge.is-on { color: var(--accent); }
      .mpd-edge.is-on path { stroke-width: 2.6; stroke-dasharray: 7 5; animation: mpd-flow 0.9s linear infinite; }
      .mpd-pulse { display: none; }
      @keyframes mpd-flow { from { stroke-dashoffset: 24; } to { stroke-dashoffset: 0; } }
      .mpd-bar {
        display: flex; align-items: center; justify-content: space-between; gap: 16px;
        padding: 12px 16px; border-radius: 10px;
        border: 1px solid var(--border); background: var(--surface);
      }
      .mpd-info { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
      .mpd-step-label { font-size: 15px; color: var(--accent); }
      .mpd-step-detail { font-size: 14px; color: var(--muted); }
      .mpd-controls { display: inline-flex; gap: 8px; flex-shrink: 0; }
      .mpd-btn {
        font-family: var(--font-sans); font-size: 13px; font-weight: 550;
        padding: 6px 12px; border-radius: 7px; cursor: pointer;
        border: 1px solid var(--border-strong); background: var(--bg); color: var(--fg);
        transition: border-color 0.15s ease, background-color 0.15s ease;
      }
      .mpd-btn:hover { border-color: var(--accent); color: var(--accent); }
      .mpd-btn.is-primary { background: var(--accent); border-color: var(--accent); color: #fff; }
      .mpd-btn.is-primary:hover { opacity: 0.9; color: #fff; }
    `;
    document.head.appendChild(style);
  }

  const labelEl = mount.querySelector(".mpd-step-label");
  const detailEl = mount.querySelector(".mpd-step-detail");
  const playBtn = mount.querySelector('[data-act="play"]');

  function render() {
    const s = STAGES[step];
    labelEl.textContent = s.label;
    detailEl.textContent = s.detail;
    mount.querySelectorAll(".mpd-node").forEach((el) => {
      el.classList.toggle("is-on", s.activeNodes.includes(el.dataset.node));
    });
    mount.querySelectorAll(".mpd-edge").forEach((el) => {
      el.classList.toggle("is-on", s.activeEdges.includes(el.dataset.edge));
    });
  }

  function stopAuto() {
    if (timer) {
      clearInterval(timer);
      timer = null;
      playBtn.textContent = "自动播放";
    }
  }

  mount.querySelector('[data-act="prev"]').addEventListener("click", () => {
    stopAuto();
    step = (step - 1 + STAGES.length) % STAGES.length;
    render();
  });
  mount.querySelector('[data-act="next"]').addEventListener("click", () => {
    stopAuto();
    step = (step + 1) % STAGES.length;
    render();
  });
  playBtn.addEventListener("click", () => {
    if (timer) {
      stopAuto();
      return;
    }
    playBtn.textContent = "暂停";
    timer = setInterval(() => {
      step = (step + 1) % STAGES.length;
      render();
    }, 1500);
  });

  mount.querySelectorAll(".mpd-node").forEach((el) => {
    el.addEventListener("click", () => {
      stopAuto();
      const id = el.dataset.node;
      if (id === "src") step = 0;
      else if (id === "core") step = 1;
      else if (id === "out-slides") step = 2;
      else step = 3;
      render();
    });
  });

  render();
}

document.querySelectorAll('[data-markc-widget$="pipeline-demo.js"]').forEach(mountWidget);
