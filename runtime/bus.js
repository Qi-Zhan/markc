/**
 * Layer 2: Pure Headless Interactive Runtime for `markc`.
 *
 * Strictly zero knowledge of site chrome (theme toggle, TOC drawer, progress bar).
 * Exposes ONLY three semantic primitives on `window.markc`:
 *   1. preview(symbolId, anchorEl, extraHtml?) -> unified HoverCard
 *   2. navigate(symbolId)                      -> smooth scroll + flash highlight (or cross-page jump)
 *   3. highlight(symbolIds[])                  -> synchronized cross-block highlighting
 */
(function initMarkcBus() {
  const payloadEl = document.getElementById("markc-page-data");
  if (!payloadEl) return;

  const pageData = JSON.parse(payloadEl.textContent || "{}");
  const currentDocId = pageData.docId;
  const symbols = pageData.symbols || {};

  // --- Shared HoverCard element ---
  const card = document.createElement("div");
  card.className = "markc-hover-card";
  card.setAttribute("role", "tooltip");
  card.hidden = true;
  document.body.appendChild(card);

  const TEXT_HOVER_DELAY_MS = 220;
  const CHART_HOVER_DELAY_MS = 100;

  let showTimer = null;
  let hideTimer = null;
  function cancelShow() {
    if (showTimer) {
      clearTimeout(showTimer);
      showTimer = null;
    }
  }
  function cancelHide() {
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
  }
  function hideCardNow() {
    cancelShow();
    cancelHide();
    card.hidden = true;
  }
  function scheduleHide() {
    cancelShow();
    cancelHide();
    hideTimer = setTimeout(() => {
      card.hidden = true;
    }, 160);
  }
  card.addEventListener("mouseenter", cancelHide);
  card.addEventListener("mouseleave", scheduleHide);

  function shouldHoverPreview(symbolId, metricHtml) {
    if (metricHtml) return true;
    const entry = symbolId ? symbols[symbolId] : null;
    if (!entry) return false;
    // Same-document heading links stay clean in-page jumps without HoverCard noise
    if (entry.docId === currentDocId && entry.kind === "heading") {
      return false;
    }
    return true;
  }

  // --- Primitive 1: preview(symbolId, anchorEl, extraHtml?) ---
  function preview(symbolId, anchorEl, extraHtml) {
    const entry = symbolId ? symbols[symbolId] : null;
    if (!entry && !extraHtml) return;

    cancelHide();
    card.innerHTML = (extraHtml || "") + (entry ? entry.previewHtml : "");

    const maxW = Math.min(380, window.innerWidth - 24);
    card.style.maxWidth = maxW + "px";
    card.style.left = "0px";
    card.style.top = "0px";
    card.hidden = false;

    const cardW = card.offsetWidth;
    const cardH = card.offsetHeight;
    const rect = anchorEl.getBoundingClientRect();

    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    let top =
      spaceBelow >= cardH || spaceBelow >= spaceAbove
        ? window.scrollY + rect.bottom + 8
        : window.scrollY + rect.top - cardH - 8;

    const minTop = window.scrollY + 12;
    const maxTop = Math.max(minTop, window.scrollY + window.innerHeight - cardH - 12);
    top = Math.max(minTop, Math.min(top, maxTop));

    const minLeft = window.scrollX + 12;
    const maxLeft = Math.max(minLeft, window.scrollX + window.innerWidth - cardW - 12);
    const left = Math.max(minLeft, Math.min(window.scrollX + rect.left, maxLeft));

    card.style.top = top + "px";
    card.style.left = left + "px";
  }

  // --- Auto-reveal enclosing `<details>` or folded `::code` lines before scrolling/highlighting ---
  function revealElement(el) {
    let cur = el;
    while (cur && cur !== document.body) {
      if (cur.tagName && cur.tagName.toLowerCase() === "details") {
        cur.open = true;
      }
      cur = cur.parentElement;
    }
    const group = el.getAttribute && el.getAttribute("data-fold-group");
    if (group !== null && el.classList && el.classList.contains("is-folded")) {
      const fig = el.closest(".markc-code");
      if (fig) setCodeFoldGroup(fig, group, true);
    }
  }

  function syncCodeToggleButton(fig) {
    const toggle = fig.querySelector(".markc-code-toggle");
    if (!toggle) return;
    const anyCollapsed = Boolean(fig.querySelector(".line.is-folded"));
    toggle.setAttribute("aria-expanded", anyCollapsed ? "false" : "true");
    toggle.textContent = anyCollapsed
      ? toggle.getAttribute("data-label-expand")
      : toggle.getAttribute("data-label-collapse");
  }

  function setCodeFoldGroup(fig, groupId, expanded) {
    fig
      .querySelectorAll('.line[data-fold-group="' + CSS.escape(groupId) + '"]')
      .forEach((line) => line.classList.toggle("is-folded", !expanded));
    fig
      .querySelectorAll('.markc-code-gap[data-fold-group="' + CSS.escape(groupId) + '"]')
      .forEach((gap) => {
        gap.hidden = expanded;
        gap.setAttribute("aria-expanded", expanded ? "true" : "false");
      });
    syncCodeToggleButton(fig);
  }

  document.querySelectorAll(".markc-code.has-focus").forEach((fig) => {
    fig.querySelectorAll(".markc-code-gap").forEach((gap) => {
      gap.addEventListener("click", () => {
        const gid = gap.getAttribute("data-fold-group");
        if (gid !== null) setCodeFoldGroup(fig, gid, true);
      });
    });

    const toggle = fig.querySelector(".markc-code-toggle");
    if (toggle) {
      toggle.addEventListener("click", () => {
        const shouldExpand = Boolean(fig.querySelector(".line.is-folded"));
        const groups = new Set();
        fig.querySelectorAll(".markc-code-gap").forEach((g) => {
          const gid = g.getAttribute("data-fold-group");
          if (gid !== null) groups.add(gid);
        });
        groups.forEach((gid) => setCodeFoldGroup(fig, gid, shouldExpand));
      });
    }
  });

  // --- Primitive 2: navigate(symbolId) ---
  function navigate(symbolId) {
    const entry = symbols[symbolId];
    if (!entry) return;

    if (entry.docId === currentDocId || entry.docId === "bib") {
      const targetId =
        entry.docId === "bib" ? "bib-" + entry.localId : entry.localId;
      const el =
        document.getElementById(targetId) ||
        document.querySelector('[data-markc-symbol="' + CSS.escape(symbolId) + '"]');
      if (el) {
        revealElement(el);
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        flashElement(el);
        history.pushState(null, "", "#" + targetId);
        return;
      }
    }
    window.location.href = entry.url;
  }

  function flashElement(el) {
    el.classList.remove("markc-flash");
    void el.offsetWidth;
    el.classList.add("markc-flash");
    setTimeout(() => el.classList.remove("markc-flash"), 1400);
  }

  // --- Primitive 3: highlight(symbolIds[]) ---
  function highlight(symbolIds) {
    document
      .querySelectorAll(".markc-highlighted")
      .forEach((el) => el.classList.remove("markc-highlighted"));

    for (const id of symbolIds || []) {
      document
        .querySelectorAll('[data-markc-symbol="' + CSS.escape(id) + '"]')
        .forEach((el) => {
          revealElement(el);
          el.classList.add("markc-highlighted");
        });
    }
  }

  window.markc = { preview, navigate, highlight };

  // --- Unified binding for `:ref`, `:cite`, algorithm links, and chart marks ---
  document
    .querySelectorAll("[data-markc-ref], [data-markc-metric]")
    .forEach((el) => {
      const symbolId = el.getAttribute("data-markc-ref");
      const metricHtml = el.getAttribute("data-markc-metric");

      if (shouldHoverPreview(symbolId, metricHtml)) {
        const delay = metricHtml ? CHART_HOVER_DELAY_MS : TEXT_HOVER_DELAY_MS;

        el.addEventListener("mouseenter", () => {
          cancelHide();
          cancelShow();
          showTimer = setTimeout(() => {
            showTimer = null;
            preview(symbolId, el, metricHtml);
            if (symbolId && metricHtml) highlight([symbolId]);
          }, delay);
        });

        el.addEventListener("mouseleave", () => {
          if (metricHtml) highlight([]);
          scheduleHide();
        });
      }

      if (symbolId) {
        el.addEventListener("click", (ev) => {
          if (
            ev.metaKey ||
            ev.ctrlKey ||
            ev.shiftKey ||
            ev.altKey ||
            ev.button !== 0
          ) {
            return;
          }
          const entry = symbols[symbolId];
          if (!entry) return;
          hideCardNow();
          if (
            el.tagName.toLowerCase() !== "a" ||
            entry.docId === currentDocId ||
            entry.docId === "bib"
          ) {
            ev.preventDefault();
            navigate(symbolId);
          }
        });
      }
    });

  // Reveal target inside collapsed `<details>` or focused `::code` on initial hash or hashchange
  function revealCurrentHash() {
    const raw = window.location.hash.slice(1);
    if (!raw) return;
    const targetId = decodeURIComponent(raw);
    const el =
      document.getElementById(targetId) ||
      document.querySelector('[data-markc-symbol="' + CSS.escape(currentDocId + "#" + targetId) + '"]');
    if (el) revealElement(el);
  }
  revealCurrentHash();
  window.addEventListener("hashchange", revealCurrentHash);

  // Optional `?demo_hover=<id>` hook for automated visual verification
  const demoHover = new URLSearchParams(window.location.search).get("demo_hover");
  if (demoHover) {
    window.addEventListener("load", () => {
      const el =
        document.getElementById(demoHover) ||
        document.querySelector('[data-markc-ref="' + CSS.escape(demoHover) + '"]');
      if (el) {
        el.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
      }
    });
  }
})();
