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

  function positionCard(anchorEl, isFootnote) {
    card.style.left = "0px";
    card.style.top = "0px";
    const cardW = card.offsetWidth;
    const cardH = card.offsetHeight;
    const rect = anchorEl.getBoundingClientRect();

    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const gap = 8;
    const showAbove = (isFootnote && spaceAbove >= cardH + gap)
      || (spaceBelow < cardH && spaceAbove > spaceBelow);
    let top = window.scrollY + (showAbove ? rect.top - cardH - gap : rect.bottom + gap);

    const minTop = window.scrollY + 12;
    const maxTop = Math.max(minTop, window.scrollY + window.innerHeight - cardH - 12);
    top = Math.max(minTop, Math.min(top, maxTop));

    const minLeft = window.scrollX + 12;
    const maxLeft = Math.max(minLeft, window.scrollX + window.innerWidth - cardW - 12);
    const idealLeft = isFootnote
      ? window.scrollX + rect.left + rect.width / 2 - Math.min(cardW / 2, 48)
      : window.scrollX + rect.left;
    const left = Math.max(minLeft, Math.min(idealLeft, maxLeft));

    card.style.top = top + "px";
    card.style.left = left + "px";
  }

  // Render a static snapshot for both preview sizes. A shadow root keeps
  // selectors, <use> and url(#...) local without stripping SVG identifiers.
  function renderFigure(container, entry) {
    const template = document.createElement("template");
    template.innerHTML = entry.previewHtml;
    const slot = template.content.querySelector(".markc-card-figure");
    if (slot && entry.docId === currentDocId && entry.meta?.figureType === "diagram") {
      const live = document.getElementById(entry.localId)?.querySelector(".markc-diagram-wrap > svg");
      if (live) {
        const clone = live.cloneNode(true);
        clone.style.cssText += ";display:block;width:100%;height:auto;max-height:var(--figure-max-height)";
        slot.replaceChildren();
        slot.attachShadow({ mode: "open" }).appendChild(clone);
      }
    }
    if (slot) slot.inert = true;
    container.replaceChildren(template.content);
  }

  function canEnlarge(entry) {
    return entry?.kind === "figure" && (entry.meta?.figureType === "diagram" || !!entry.meta?.fallback);
  }

  function openFigure(entry) {
    const dialog = document.createElement("dialog");
    dialog.className = "markc-lightbox";
    const zh = document.documentElement.lang.startsWith("zh");
    dialog.setAttribute("aria-label", entry.title);
    dialog.innerHTML = `<div class="markc-lightbox-panel">
      <div class="markc-lightbox-actions">
        <a>${zh ? "跳转到原图" : "Go to figure"} ↗</a>
        <button type="button" autofocus aria-label="${zh ? "关闭" : "Close"}">×</button>
      </div>
      <div class="markc-lightbox-body"></div>
    </div>`;
    const link = dialog.querySelector("a");
    link.href = entry.docId === currentDocId ? "#" + entry.localId : entry.url;
    link.addEventListener("click", (ev) => {
      if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button !== 0) return;
      ev.preventDefault();
      dialog.close();
      navigate(entry.id);
    });
    dialog.querySelector("button").addEventListener("click", () => dialog.close());
    dialog.addEventListener("click", (ev) => {
      if (ev.target === dialog) dialog.close();
    });
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    renderFigure(dialog.querySelector(".markc-lightbox-body"), entry);
    document.body.appendChild(dialog);
    dialog.showModal();
  }

  // --- Primitive 1: preview(symbolId, anchorEl, extraHtml?) ---
  function preview(symbolId, anchorEl, extraHtml) {
    const entry = symbolId ? symbols[symbolId] : null;
    if (!entry && !extraHtml) return;

    cancelHide();
    const isFootnote = anchorEl.hasAttribute("data-footnote-ref");
    const isFigure = Boolean(entry && entry.kind === "figure" && !isFootnote);
    card.classList.toggle("is-footnote", isFootnote);
    card.classList.toggle("is-figure", isFigure);
    if (isFigure && !extraHtml) {
      renderFigure(card, entry);
    } else {
      card.innerHTML = (extraHtml || "") + (entry ? entry.previewHtml : "");
    }

    card.hidden = false;
    positionCard(anchorEl, isFootnote);

    const img = card.querySelector(".markc-card-figure img");
    if (img && !img.complete) {
      img.addEventListener(
        "load",
        () => {
          if (!card.hidden && card.contains(img)) positionCard(anchorEl, isFootnote);
        },
        { once: true },
      );
    }
  }

  // --- Auto-reveal enclosing `<details>` or focused `::code` block before scrolling/highlighting ---
  function setCodeExpanded(fig, expanded) {
    fig.classList.toggle("is-expanded", expanded);
    const toggle = fig.querySelector(".markc-code-toggle");
    if (toggle) {
      toggle.setAttribute("aria-expanded", expanded ? "true" : "false");
      const title = toggle.getAttribute(
        expanded ? "data-title-collapse" : "data-title-expand",
      );
      if (title) {
        toggle.setAttribute("title", title);
        toggle.setAttribute("aria-label", title);
      }
    }
  }

  const revealHandlers = [];
  function onReveal(handler) {
    if (typeof handler === "function") revealHandlers.push(handler);
  }

  function revealElement(el, opts) {
    let revealed = false;
    let cur = el;
    while (cur && cur !== document.body) {
      if (cur.tagName && cur.tagName.toLowerCase() === "details" && !cur.open) {
        cur.open = true;
        revealed = true;
      }
      cur = cur.parentElement;
    }
    if (el.classList && el.classList.contains("is-folded")) {
      const fig = el.closest(".markc-code.has-focus");
      if (fig && !fig.classList.contains("is-expanded")) {
        setCodeExpanded(fig, true);
        revealed = true;
      }
    }
    for (const handler of revealHandlers) {
      if (handler(el, opts) === true) revealed = true;
    }
    return revealed;
  }

  document.querySelectorAll(".markc-code.has-focus .markc-code-toggle").forEach((toggle) => {
    toggle.addEventListener("click", () => {
      const fig = toggle.closest(".markc-code.has-focus");
      if (!fig) return;
      setCodeExpanded(fig, !fig.classList.contains("is-expanded"));
    });
  });

  function resolveTargets(symbolId) {
    if (!symbolId) return [];
    const entry = symbols[symbolId];
    if (
      entry &&
      entry.docId === currentDocId &&
      entry.meta &&
      typeof entry.meta.lineOwner === "string" &&
      Array.isArray(entry.meta.lines) &&
      entry.meta.lines.length > 0
    ) {
      const els = [];
      for (const ln of entry.meta.lines) {
        const lineEl = document.getElementById(entry.meta.lineOwner + ":L" + ln);
        if (lineEl) els.push(lineEl);
      }
      if (els.length > 0) return els;
    }
    if (entry) {
      if (entry.docId === currentDocId || entry.docId === "bib") {
        const targetId =
          entry.docId === "bib" ? "bib-" + entry.localId : entry.localId;
        const el =
          document.getElementById(targetId) ||
          document.querySelector('[data-markc-symbol="' + CSS.escape(symbolId) + '"]');
        if (el) return [el];
      }
      return [];
    }
    return Array.from(
      document.querySelectorAll('[data-markc-symbol="' + CSS.escape(symbolId) + '"]'),
    );
  }

  function isElementVisibleInViewport(el) {
    if (window.getComputedStyle(el).visibility === "hidden") return false;
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0 || rect.width <= 0) return false;
    if (rect.right <= 0 || rect.left >= window.innerWidth) return false;
    return true;
  }

  function isInPlaceHighlightable(symbolId) {
    const entry = symbolId ? symbols[symbolId] : null;
    if (!entry || entry.docId !== currentDocId) return false;
    if (entry.kind === "figure") {
      const targets = resolveTargets(symbolId);
      if (targets.length !== 1) return false;
      if (!isElementVisibleInViewport(targets[0])) return false;
      const rect = targets[0].getBoundingClientRect();
      const visibleTop = Math.max(rect.top, 44);
      const visibleBottom = Math.min(rect.bottom, window.innerHeight - 12);
      const visibleH = Math.max(0, visibleBottom - visibleTop);
      return visibleH >= Math.min(rect.height * 0.65, 260);
    }
    if (
      !entry.meta ||
      typeof entry.meta.lineOwner !== "string" ||
      !Array.isArray(entry.meta.lines) ||
      entry.meta.lines.length === 0
    ) {
      return false;
    }
    const targets = resolveTargets(symbolId);
    if (targets.length !== entry.meta.lines.length) return false;
    let minTop = Infinity;
    let maxBottom = -Infinity;
    for (const el of targets) {
      if (!isElementVisibleInViewport(el)) return false;
      const rect = el.getBoundingClientRect();
      if (rect.top < minTop) minTop = rect.top;
      if (rect.bottom > maxBottom) maxBottom = rect.bottom;
    }
    return minTop >= 44 && maxBottom <= window.innerHeight - 12;
  }

  // --- Primitive 2: navigate(symbolId) ---
  function navigate(symbolId) {
    const entry = symbols[symbolId];
    if (!entry) return;

    const targets = resolveTargets(symbolId);
    if (targets.length > 0) {
      for (const el of targets) revealElement(el);
      const anchor = targets[Math.floor(targets.length / 2)] || targets[0];
      anchor.scrollIntoView({ behavior: "smooth", block: "center" });
      for (const el of targets) flashElement(el);
      const targetId =
        entry.docId === "bib" ? "bib-" + entry.localId : entry.localId;
      history.pushState(null, "", "#" + targetId);
      return;
    }
    window.location.href = entry.url;
  }

  function flashElement(el) {
    el.classList.remove("markc-flash");
    void el.offsetWidth;
    el.classList.add("markc-flash");
    setTimeout(() => el.classList.remove("markc-flash"), 1400);
  }

  // --- Primitive 3: highlight(symbolIds[], opts?) ---
  function highlight(symbolIds, opts) {
    const shouldReveal = !opts || opts.reveal !== false;
    document
      .querySelectorAll(".markc-highlighted")
      .forEach((el) => el.classList.remove("markc-highlighted"));

    for (const id of symbolIds || []) {
      for (const el of resolveTargets(id)) {
        if (shouldReveal) revealElement(el);
        el.classList.add("markc-highlighted");
      }
    }
  }

  window.markc = { preview, navigate, highlight, onReveal };

  // Correspondences are local to a comparison. An explicit scope can span several figures.
  function syncScope(el) {
    return el.closest("[data-markc-sync-scope]") || el.closest(".markc-diagram-fig");
  }

  function syncMember(target) {
    if (!(target instanceof Element)) return null;
    const member = target.closest("[data-markc-sync]");
    const scope = member && syncScope(member);
    return scope && scope === syncScope(target) ? member : null;
  }

  function syncGroups(el) {
    return el.getAttribute("data-markc-sync").match(/\S+/g) || [];
  }

  const SYNC_GAP_MS = 100;
  let hoveredMember = null;
  let focusedMember = null;
  let syncSource = null;
  let syncPeers = [];
  let gapTimer = null;
  function updateSync(source) {
    clearTimeout(gapTimer);
    gapTimer = null;
    if (source === syncSource) return;
    syncSource = source;
    for (const peer of syncPeers) peer.classList.remove("markc-sync-active", "markc-sync-muted");
    syncPeers = [];
    const scope = source && syncScope(source);
    if (!scope || !source.hasAttribute("data-markc-sync")) return;
    const names = new Set(syncGroups(source));
    if (!names.size) return;
    syncPeers = Array.from(scope.querySelectorAll("[data-markc-sync]")).filter(el => syncScope(el) === scope);
    for (const peer of syncPeers) {
      if (syncGroups(peer).some(name => names.has(name))) {
        peer.classList.add("markc-sync-active");
      }
    }
    // Parents appear first. Fade an unrelated branch once, keeping matches and nested scopes intact.
    const boundary = scope.hasAttribute("data-markc-sync-scope")
      ? "[data-markc-sync-scope]" : "[data-markc-sync-scope], .markc-diagram-fig";
    for (const peer of syncPeers) {
      if (peer.closest(".markc-sync-active, .markc-sync-muted")) continue;
      if (peer.querySelector(`.markc-sync-active, ${boundary}`)) continue;
      peer.classList.add("markc-sync-muted");
    }
  }

  function syncPointer(target) {
    hoveredMember = syncMember(target);
    // Keep the current match while crossing a narrow gap or the background of a shared group.
    if (syncSource && hoveredMember !== syncSource && target instanceof Element
        && (!hoveredMember || hoveredMember.contains(syncSource)) && syncScope(target) === syncScope(syncSource)) {
      gapTimer ??= setTimeout(() => updateSync(hoveredMember || focusedMember), SYNC_GAP_MS);
      return;
    }
    updateSync(hoveredMember || focusedMember);
  }

  document.addEventListener("pointerover", event => syncPointer(event.target));
  document.addEventListener("pointerout", event => syncPointer(event.relatedTarget));
  document.addEventListener("focusin", event => {
    focusedMember = event.target.matches(":focus-visible") ? syncMember(event.target) : null;
    updateSync(focusedMember || hoveredMember);
  });
  document.addEventListener("focusout", () => {
    focusedMember = null;
    updateSync(hoveredMember);
  });

  // --- Unified binding for references, chart marks, and Markdown footnotes ---
  document
    .querySelectorAll("[data-markc-ref], [data-markc-metric], a[data-footnote-ref]")
    .forEach((el) => {
      const symbolId = el.getAttribute("data-markc-ref");
      const metricHtml = el.getAttribute("data-markc-metric");
      const footnote = el.hasAttribute("data-footnote-ref")
        ? document.getElementById(el.hash.slice(1))?.cloneNode(true)
        : null;
      footnote?.querySelectorAll("[data-footnote-backref]").forEach((link) => link.remove());
      const previewHtml = footnote?.innerHTML ?? metricHtml;

      let inPlaceActive = false;

      if (footnote || shouldHoverPreview(symbolId, metricHtml)) {
        const delay = metricHtml ? CHART_HOVER_DELAY_MS : TEXT_HOVER_DELAY_MS;
        const showPreview = () => {
          cancelShow();
          preview(symbolId, el, previewHtml);
          if (symbolId && metricHtml) highlight([symbolId], { reveal: false });
        };

        el.addEventListener("mouseenter", () => {
          cancelHide();
          cancelShow();
          if (!footnote && !metricHtml && symbolId && isInPlaceHighlightable(symbolId)) {
            hideCardNow();
            highlight([symbolId], { reveal: false });
            inPlaceActive = true;
            return;
          }
          showTimer = setTimeout(showPreview, delay);
        });

        el.addEventListener("mouseleave", () => {
          if (inPlaceActive) {
            inPlaceActive = false;
            highlight([]);
          }
          if (metricHtml) highlight([]);
          scheduleHide();
        });

        if (footnote) {
          el.addEventListener("focus", showPreview);
          el.addEventListener("blur", hideCardNow);
          el.addEventListener("click", hideCardNow);
        } else if (!metricHtml && symbolId) {
          el.addEventListener("focus", () => {
            if (isInPlaceHighlightable(symbolId)) {
              highlight([symbolId], { reveal: false });
              inPlaceActive = true;
            }
          });
          el.addEventListener("blur", () => {
            if (inPlaceActive) {
              inPlaceActive = false;
              highlight([]);
            }
          });
        }
      }

      if (symbolId) {
        const entry = symbols[symbolId];
        const enlarge = canEnlarge(entry) && typeof window.HTMLDialogElement?.prototype.showModal === "function";
        if (enlarge) el.setAttribute("aria-haspopup", "dialog");
        if (el.getAttribute("role") === "link" && el.localName !== "a") {
          el.addEventListener("keydown", event => {
            if (event.target === el && event.key === "Enter") {
              event.preventDefault();
              hideCardNow();
              if (enlarge) openFigure(entry);
              else navigate(symbolId);
            }
          });
        }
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
          if (!entry) return;
          hideCardNow();
          if (enlarge) {
            ev.preventDefault();
            openFigure(entry);
            return;
          }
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

  // Reveal and scroll to target inside collapsed `<details>` or focused `::code` on hash load/change
  function revealCurrentHash(opts) {
    const raw = window.location.hash.slice(1);
    if (!raw) return;
    const targetId = decodeURIComponent(raw);
    const directEl = document.getElementById(targetId);
    const targets = directEl ? [directEl] : resolveTargets(currentDocId + "#" + targetId);
    if (targets.length === 0) return;
    let revealed = false;
    for (const el of targets) {
      if (revealElement(el, opts)) revealed = true;
    }
    const first = targets[0];
    if (
      revealed ||
      targets.length > 1 ||
      first.classList.contains("markc-diagram-fig") ||
      first.classList.contains("line") ||
      first.classList.contains("markc-alg-line") ||
      first.id.startsWith("bib-")
    ) {
      first.scrollIntoView({ behavior: "auto", block: "center" });
      for (const el of targets) flashElement(el);
    }
  }
  // Let the page shell register reveal handlers and widget modules finish layout first.
  if (window.location.hash) {
    const restoreHash = () => revealCurrentHash({ instant: true });
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", restoreHash, { once: true });
    } else {
      restoreHash();
    }
  }
  window.addEventListener("hashchange", () => revealCurrentHash());

  // Fallback for browsers without ::details-content print support: expand references for print, then restore
  const printOpenedFolds = [];
  window.addEventListener("beforeprint", () => {
    printOpenedFolds.length = 0;
    document.querySelectorAll("details.markc-references-fold").forEach((el) => {
      if (!el.open) {
        el.open = true;
        printOpenedFolds.push(el);
      }
    });
  });
  window.addEventListener("afterprint", () => {
    while (printOpenedFolds.length > 0) {
      printOpenedFolds.pop().open = false;
    }
  });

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
