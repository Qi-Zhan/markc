/**
 * Layer 3: Zero-dependency Slide Deck Runtime (`web/slides.js`).
 *
 * Uses a single normalized state `{ index, step, mode }` funneled through
 * `navigateTo()`, and integrates with Layer 2 (`runtime/bus.js`) exclusively
 * via `window.markc.onReveal()` so every reference mechanism (text `:ref`,
 * citations, algorithm lines, SVG/chart targets, and hash jumps) stays unified.
 */
(function initMarkcSlides() {
  const deck = document.getElementById("markc-deck");
  const viewport = document.getElementById("markc-slides-viewport");
  if (!deck || !viewport) return;

  const slides = Array.from(deck.querySelectorAll(":scope > .markc-slide"));
  if (slides.length === 0) return;

  // A presentation history entry always has scrollY=0. Restore by slide/step
  // across view changes instead of letting the browser restore that offset.
  if ("scrollRestoration" in window.history) window.history.scrollRestoration = "manual";

  // The same ordered list drives keyboard steps, #N.S and jumps into nested steps.
  const stepsBySlide = slides.map(slide => Array.from(slide.querySelectorAll(".markc-step")));

  const SLIDE_W = 1280;
  const SLIDE_H = 720;

  slides.forEach((slide, i) => {
    const label = `${i + 1} / ${slides.length}`;
    slide.setAttribute("data-slide-num", String(i + 1));
    const inner = slide.querySelector(".markc-slide-inner");
    if (inner) inner.setAttribute("data-slide-num", label);
  });

  // --- Shared light/dark theme persistence (matches web/shell.js) ---
  function safeGet(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  }
  function safeSet(key, val) {
    try {
      window.localStorage.setItem(key, val);
    } catch {
      // Ignore in sandboxed/private contexts
    }
  }

  const themeBtn = document.getElementById("markc-theme-toggle");
  function applyTheme(mode) {
    document.documentElement.setAttribute("data-theme", mode);
    if (themeBtn) {
      themeBtn.setAttribute(
        "aria-label",
        mode === "dark" ? "Switch to light mode" : "Switch to dark mode",
      );
    }
  }
  const initialTheme =
    new URLSearchParams(window.location.search).get("theme") ||
    safeGet("markc-theme") ||
    (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light");
  applyTheme(initialTheme);

  if (themeBtn) {
    themeBtn.addEventListener("click", () => {
      const next =
        document.documentElement.getAttribute("data-theme") === "dark"
          ? "light"
          : "dark";
      safeSet("markc-theme", next);
      applyTheme(next);
    });
  }

  // --- Controls ---
  const prevBtn = document.getElementById("markc-slide-prev");
  const nextBtn = document.getElementById("markc-slide-next");
  const counterEl = document.getElementById("markc-slide-counter");
  const progressFill = document.getElementById("markc-slides-progress-fill");
  const overviewBtn = document.getElementById("markc-slides-overview-btn");
  const overviewBar = document.getElementById("markc-overview-bar");
  const overviewCloseBtn = document.getElementById("markc-overview-close");
  const viewBtn = document.getElementById("markc-slides-view-btn");
  const fullscreenBtn = document.getElementById("markc-slides-fullscreen-btn");
  const blackoutEl = document.getElementById("markc-slides-blackout");
  const jumpToast = document.getElementById("markc-jump-toast");
  const helpModal = document.getElementById("markc-help-modal");
  const helpCloseBtn = document.getElementById("markc-help-close");
  const hasNotes = document.body.getAttribute("data-has-notes") === "true";

  // --- Single Source of Truth State ---
  let state = {
    index: 0,
    step: 0,
    mode: "present", // "present" | "overview" | "read"
  };
  let jumpBuffer = "";
  let jumpTimer = null;

  function normalize(next) {
    const index = Math.max(0, Math.min(slides.length - 1, next.index));
    const maxStep = stepsBySlide[index].length;
    const step = Math.max(0, Math.min(maxStep, next.step));
    const mode =
      next.mode === "overview" || next.mode === "read" ? next.mode : "present";
    return { index, step, mode };
  }

  function updateScale() {
    if (state.mode === "overview") {
      const firstCard = slides[0];
      if (firstCard && firstCard.clientWidth > 0) {
        deck.style.setProperty(
          "--overview-scale",
          (firstCard.clientWidth / SLIDE_W).toFixed(4),
        );
      }
      return;
    }
    if (state.mode !== "present") return;

    const isFs = Boolean(document.fullscreenElement);
    document.body.classList.toggle("is-fullscreen", isFs);
    const padX = isFs ? 0 : 44;
    const padY = isFs ? 0 : 54;
    const availW = Math.max(320, window.innerWidth - padX);
    const availH = Math.max(200, window.innerHeight - padY);
    const scale = Math.min(availW / SLIDE_W, availH / SLIDE_H);
    document.documentElement.style.setProperty("--slide-scale", scale.toFixed(4));
  }

  function syncHash(s) {
    const target = s.step > 0 ? `#${s.index + 1}.${s.step}` : `#${s.index + 1}`;
    if (window.location.hash !== target) {
      try {
        window.history.replaceState(null, "", target);
      } catch {
        // Ignore in opaque origins
      }
    }
  }

  function render(prev, next, opts = {}) {
    const isOverview = next.mode === "overview";
    const isRead = next.mode === "read";
    const modeChanged = prev.mode !== next.mode;

    if (opts.instant || modeChanged) {
      document.body.classList.add("no-transition");
    }

    document.body.classList.toggle("is-overview", isOverview);
    document.body.setAttribute("data-slide-view", isRead ? "read" : "present");
    if (overviewBar) overviewBar.hidden = !isOverview;

    if (viewBtn) {
      const label = viewBtn.getAttribute(
        isRead ? "data-label-present" : "data-label-read",
      );
      if (label) {
        viewBtn.setAttribute("title", label);
        viewBtn.setAttribute("aria-label", label);
      }
      viewBtn.setAttribute("aria-pressed", isRead ? "true" : "false");
    }

    slides.forEach((slide, i) => {
      const active = i === next.index;
      const isNear = active || i === prev.index || Math.abs(i - next.index) <= 1;

      slide.classList.toggle("is-active", active);
      slide.classList.toggle("is-past", i < next.index);
      slide.classList.toggle("is-future", i > next.index);
      slide.classList.toggle("is-far", !isNear);
      slide.setAttribute("aria-hidden", active || isRead || isOverview ? "false" : "true");

      stepsBySlide[i].forEach((el, sIdx) => {
        const revealed = i < next.index || (active && sIdx < next.step);
        el.classList.toggle("is-revealed", revealed);
      });
    });

    const curSteps = stepsBySlide[next.index];
    if (counterEl) {
      counterEl.textContent = `${next.index + 1} / ${slides.length}`;
    }
    if (progressFill) {
      const ratio = slides.length <= 1 ? 1 : next.index / (slides.length - 1);
      progressFill.style.transform = `scaleX(${ratio.toFixed(4)})`;
    }
    if (prevBtn) {
      prevBtn.disabled = next.index === 0 && next.step === 0;
    }
    if (nextBtn) {
      nextBtn.disabled =
        next.index === slides.length - 1 && next.step >= curSteps.length;
    }

    if (opts.instant || modeChanged) {
      void deck.offsetWidth;
      document.body.classList.remove("no-transition");
    }

    if (isOverview) {
      window.requestAnimationFrame(() => {
        updateScale();
        slides[next.index].scrollIntoView({
          block: modeChanged ? "center" : "nearest",
          behavior: modeChanged ? "instant" : "smooth",
        });
      });
    } else {
      updateScale();
      if (isRead && (modeChanged || opts.scrollInRead)) {
        const slide = slides[next.index];
        slide.scrollIntoView({
          behavior: modeChanged || opts.instant ? "instant" : "smooth",
          block: slide.clientHeight > window.innerHeight ? "start" : "center",
        });
      }
    }
  }

  function navigateTo(patch, opts = {}) {
    const prev = state;
    const next = normalize({ ...prev, ...patch });
    state = next;
    render(prev, next, opts);
    // A mode-only switch must preserve the current symbol URL.
    const moved = prev.index !== next.index || prev.step !== next.step;
    if (opts.syncHash !== false && (moved || !window.location.hash)) {
      syncHash(next);
    }
  }

  // Reading is also navigation. Follow the slide at the viewport center without
  // scrolling it back into place. At either end a short slide may never reach center.
  function followReadingPosition() {
    if (state.mode !== "read") return;
    const center = window.innerHeight / 2;
    const last = slides.length - 1;
    let index = slides.findIndex(slide => slide.getBoundingClientRect().bottom >= center);
    if (slides[0].getBoundingClientRect().top >= 0) index = 0;
    else if (slides[last].getBoundingClientRect().bottom <= window.innerHeight) index = last;
    if (index >= 0 && index !== state.index) navigateTo({ index, step: 0 });
  }

  // Intermediate frames of a smooth jump must not overwrite its destination.
  const readingEvent = "onscrollend" in window ? "scrollend" : "scroll";
  window.addEventListener(readingEvent, followReadingPosition, { passive: true });

  function next() {
    if (state.mode === "read") {
      navigateTo({ index: state.index + 1, step: 0 }, { scrollInRead: true });
      return;
    }
    const steps = stepsBySlide[state.index];
    if (state.step < steps.length) {
      navigateTo({ step: state.step + 1 });
    } else if (state.index < slides.length - 1) {
      navigateTo({ index: state.index + 1, step: 0 });
    }
  }

  function prev() {
    if (state.mode === "read") {
      navigateTo({ index: state.index - 1, step: 0 }, { scrollInRead: true });
      return;
    }
    if (state.step > 0) {
      navigateTo({ step: state.step - 1 });
    } else if (state.index > 0) {
      const prevSteps = stepsBySlide[state.index - 1];
      navigateTo({ index: state.index - 1, step: prevSteps.length });
    }
  }

  function toggleNotes() {
    if (!hasNotes) return;
    document.body.classList.toggle("show-notes");
  }

  function toggleFullscreen() {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }

  function toggleBlackout(force) {
    if (!blackoutEl) return;
    blackoutEl.hidden = typeof force === "boolean" ? !force : !blackoutEl.hidden;
  }

  function setHelp(open) {
    if (!helpModal) return;
    helpModal.hidden = !open;
  }

  function clearJumpBuffer() {
    jumpBuffer = "";
    if (jumpTimer) {
      clearTimeout(jumpTimer);
      jumpTimer = null;
    }
    if (jumpToast) jumpToast.hidden = true;
  }

  function pushJumpDigit(digit) {
    jumpBuffer = (jumpBuffer + digit).slice(0, 3);
    if (jumpToast) {
      jumpToast.textContent = `→ ${jumpBuffer} / ${slides.length}`;
      jumpToast.hidden = false;
    }
    if (jumpTimer) clearTimeout(jumpTimer);
    jumpTimer = setTimeout(clearJumpBuffer, 1600);
  }

  function commitJumpBuffer() {
    if (!jumpBuffer) return false;
    const target = parseInt(jumpBuffer, 10) - 1;
    clearJumpBuffer();
    if (Number.isFinite(target)) {
      navigateTo(
        {
          index: target,
          step: 0,
          mode: state.mode === "overview" ? "present" : state.mode,
        },
        { scrollInRead: true },
      );
    }
    return true;
  }

  // --- Reveal a DOM target inside any slide / ::pause step ---
  function revealTargetElement(targetEl, opts = {}) {
    const slideEl = targetEl?.closest?.(".markc-slide");
    if (!slideEl) return false;
    const slideIdx = slides.indexOf(slideEl);
    if (slideIdx < 0) return false;

    const stepEl = targetEl.closest?.(".markc-step");
    const requiredStep = stepEl ? stepsBySlide[slideIdx].indexOf(stepEl) + 1 : 0;
    const nextStep =
      slideIdx === state.index
        ? Math.max(state.step, requiredStep)
        : requiredStep;
    const nextMode = state.mode === "overview" ? "present" : state.mode;

    const changed =
      slideIdx !== state.index ||
      nextStep !== state.step ||
      nextMode !== state.mode;
    if (changed) {
      navigateTo(
        { index: slideIdx, step: nextStep, mode: nextMode },
        { syncHash: false, scrollInRead: true, instant: opts.instant },
      );
    }
    return changed;
  }

  // Register with Layer 2 (`bus.js`) so ALL reference navigation (`:ref`, citations,
  // algorithm lines, SVG/chart targets, `window.markc.navigate()`, & hash jumps)
  // flows through a single unified mechanism.
  window.markc?.onReveal?.(revealTargetElement);

  function parseNumericHash(rawHash) {
    const h = (rawHash || "").replace(/^#/, "");
    const m = h.match(/^(\d+)(?:\.(\d+))?$/);
    if (!m) return null;
    return {
      index: parseInt(m[1], 10) - 1,
      step: m[2] ? parseInt(m[2], 10) : 0,
    };
  }

  // --- Wire UI controls ---
  prevBtn?.addEventListener("click", prev);
  nextBtn?.addEventListener("click", next);
  counterEl?.addEventListener("click", () =>
    navigateTo({ mode: state.mode === "overview" ? "present" : "overview" }),
  );
  overviewBtn?.addEventListener("click", () =>
    navigateTo({ mode: state.mode === "overview" ? "present" : "overview" }),
  );
  overviewCloseBtn?.addEventListener("click", () =>
    navigateTo({ mode: "present" }),
  );
  viewBtn?.addEventListener("click", () =>
    navigateTo({ mode: state.mode === "read" ? "present" : "read" }),
  );
  fullscreenBtn?.addEventListener("click", toggleFullscreen);
  blackoutEl?.addEventListener("click", () => toggleBlackout(false));
  helpCloseBtn?.addEventListener("click", () => setHelp(false));
  helpModal?.addEventListener("click", (ev) => {
    if (ev.target === helpModal) setHelp(false);
  });

  slides.forEach((slide, idx) => {
    slide.addEventListener("click", () => {
      if (state.mode !== "overview") return;
      navigateTo({ index: idx, step: 0, mode: "present" }, { instant: true });
    });
  });

  // --- Keyboard shortcuts ---
  document.addEventListener("keydown", (ev) => {
    if (document.querySelector("dialog[open]")) return;
    const tag = ev.target?.tagName?.toLowerCase();
    if (
      tag === "input" ||
      tag === "textarea" ||
      tag === "select" ||
      ev.target?.isContentEditable
    ) {
      return;
    }
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;

    if (blackoutEl && !blackoutEl.hidden) {
      if (ev.key === "b" || ev.key === "B" || ev.key === "Escape" || ev.key === " ") {
        ev.preventDefault();
        toggleBlackout(false);
      }
      return;
    }

    // Some input methods report a full-width character or "Process" for Shift+/.
    const helpKey = ev.key === "?" || ev.key === "？" || (ev.shiftKey && ev.code === "Slash");
    if (helpModal && helpKey) {
      ev.preventDefault();
      if (!ev.repeat) setHelp(helpModal.hidden);
      return;
    }

    if (helpModal && !helpModal.hidden) {
      if (ev.key === "Escape") {
        ev.preventDefault();
        setHelp(false);
      }
      return;
    }

    if (/^[0-9]$/.test(ev.key) && !ev.shiftKey) {
      ev.preventDefault();
      pushJumpDigit(ev.key);
      return;
    }
    if (ev.key === "Enter" && jumpBuffer) {
      ev.preventDefault();
      commitJumpBuffer();
      return;
    }
    if (ev.key === "Backspace" && jumpBuffer) {
      ev.preventDefault();
      jumpBuffer = jumpBuffer.slice(0, -1);
      if (!jumpBuffer) clearJumpBuffer();
      else if (jumpToast) jumpToast.textContent = `→ ${jumpBuffer} / ${slides.length}`;
      return;
    }

    if (state.mode === "overview") {
      if (ev.key === "ArrowRight" || ev.key === "l") {
        ev.preventDefault();
        navigateTo({ index: state.index + 1, step: 0 }, { instant: true });
        return;
      }
      if (ev.key === "ArrowLeft" || ev.key === "h") {
        ev.preventDefault();
        navigateTo({ index: state.index - 1, step: 0 }, { instant: true });
        return;
      }
      if (ev.key === "Enter") {
        ev.preventDefault();
        navigateTo({ mode: "present" }, { instant: true });
        return;
      }
    }

    switch (ev.key) {
      case "ArrowRight":
      case "PageDown":
      case " ":
      case "l":
      case "j":
        if (state.mode === "overview") return;
        if (state.mode === "read" && ev.key === " ") return;
        ev.preventDefault();
        if (ev.shiftKey && ev.key === "ArrowRight") {
          navigateTo({ index: state.index + 1, step: 0 }, { scrollInRead: true });
        } else {
          next();
        }
        break;
      case "ArrowDown":
        if (state.mode !== "present") return;
        ev.preventDefault();
        next();
        break;
      case "ArrowLeft":
      case "PageUp":
      case "h":
      case "k":
        if (state.mode === "overview") return;
        ev.preventDefault();
        if (ev.shiftKey && ev.key === "ArrowLeft") {
          navigateTo({ index: state.index - 1, step: 0 }, { scrollInRead: true });
        } else {
          prev();
        }
        break;
      case "ArrowUp":
        if (state.mode !== "present") return;
        ev.preventDefault();
        prev();
        break;
      case "Home":
        if (state.mode === "overview") return;
        ev.preventDefault();
        navigateTo({ index: 0, step: 0 }, { scrollInRead: true });
        break;
      case "End":
        if (state.mode === "overview") return;
        ev.preventDefault();
        navigateTo(
          { index: slides.length - 1, step: stepsBySlide[slides.length - 1].length },
          { scrollInRead: true },
        );
        break;
      case "o":
      case "O":
        ev.preventDefault();
        navigateTo({ mode: state.mode === "overview" ? "present" : "overview" });
        break;
      case "Escape":
        if (jumpBuffer) {
          ev.preventDefault();
          clearJumpBuffer();
        } else if (state.mode === "overview") {
          ev.preventDefault();
          navigateTo({ mode: "present" });
        }
        break;
      case "v":
      case "V":
        ev.preventDefault();
        navigateTo({ mode: state.mode === "read" ? "present" : "read" });
        break;
      case "f":
      case "F":
        ev.preventDefault();
        toggleFullscreen();
        break;
      case "b":
      case "B":
        if (state.mode === "present") {
          ev.preventDefault();
          toggleBlackout();
        }
        break;
      case "n":
      case "N":
        if (hasNotes) {
          ev.preventDefault();
          toggleNotes();
        }
        break;
    }
  });

  // --- Touch swipe navigation in presentation mode ---
  let touchStartX = 0;
  let touchStartY = 0;
  viewport.addEventListener(
    "touchstart",
    (ev) => {
      if (state.mode !== "present" || ev.touches.length !== 1) return;
      touchStartX = ev.touches[0].clientX;
      touchStartY = ev.touches[0].clientY;
    },
    { passive: true },
  );
  viewport.addEventListener(
    "touchend",
    (ev) => {
      if (state.mode !== "present" || ev.changedTouches.length !== 1) return;
      const dx = ev.changedTouches[0].clientX - touchStartX;
      const dy = ev.changedTouches[0].clientY - touchStartY;
      if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        if (dx < 0) next();
        else prev();
      }
    },
    { passive: true },
  );

  // Only the preview server injects this marker. Measure unscaled slide pixels,
  // including offscreen slides, after fonts and late-loading widgets have settled.
  function watchOverflow() {
    if (!document.querySelector("script[data-markc-serve]")) return;
    const bodies = slides.map(slide => slide.querySelector(".markc-slide-body"));
    const reported = new Map();
    function check() {
      if (state.mode !== "present") return;
      bodies.forEach((body, i) => {
        const height = body.scrollHeight - body.clientHeight;
        const width = body.scrollWidth - body.clientWidth;
        const issues = [];
        if (height > 2) issues.push(`${height}px vertically`);
        if (width > 2) issues.push(`${width}px horizontally`);
        const message = issues.join(", ");
        if (reported.get(i) === message) return;
        reported.set(i, message);
        if (message) console.warn(`[markc] Slide ${i + 1} overflows by ${message}: ${slides[i].dataset.slideTitle}`);
      });
    }

    check();
    const observer = new ResizeObserver(check);
    for (const body of bodies) {
      observer.observe(body);
      for (const child of body.children) observer.observe(child);
    }
  }
  window.addEventListener("load", watchOverflow, { once: true });

  // Print the same slide layout from presentation, overview and handout mode.
  // Keep the live navigation state and the user's saved theme untouched.
  let printTheme;
  window.addEventListener("beforeprint", () => {
    if (printTheme !== undefined) return;
    printTheme = document.documentElement.dataset.theme;
    applyTheme("light");
    document.body.dataset.slideView = "print";
    document.body.classList.remove("is-overview");
  });
  window.addEventListener("afterprint", () => {
    if (printTheme === undefined) return;
    applyTheme(printTheme);
    printTheme = undefined;
    document.body.dataset.slideView = state.mode === "read" ? "read" : "present";
    document.body.classList.toggle("is-overview", state.mode === "overview");
  });

  // --- Resize, fullscreen, and numeric hash navigation ---
  window.addEventListener("resize", updateScale);
  document.addEventListener("fullscreenchange", updateScale);
  window.addEventListener("hashchange", () => {
    const parsed = parseNumericHash(window.location.hash);
    if (parsed) {
      navigateTo(parsed, { syncHash: false, scrollInRead: true, instant: true });
    }
  });

  // --- Initial state commit (no fly-in animation on first load) ---
  const initialMode =
    new URLSearchParams(window.location.search).get("view") === "read"
      ? "read"
      : "present";
  // Keep a named fragment intact for the bus to resolve after the shell is ready.
  const numeric = parseNumericHash(window.location.hash);
  navigateTo(
    { ...numeric, mode: initialMode },
    { syncHash: !window.location.hash, instant: true },
  );
})();
