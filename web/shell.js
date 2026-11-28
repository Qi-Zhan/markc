/**
 * Layer 3: Site Shell UI Controller (`web/shell.js`).
 *
 * Completely decoupled from Layer 2 (`runtime/bus.js`): handles only
 * visual shell chrome — theme switching, responsive Left TOC rail/drawer,
 * reading progress indicator, and deterministic TOC scroll-spy.
 * When migrating Layer 3 to Astro, replace or discard this file freely.
 */
(function initMarkcShell() {
  function safeStorageGet(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function safeStorageSet(key, val) {
    try {
      window.localStorage.setItem(key, val);
    } catch {
      // Ignore in sandboxed/private browsing contexts
    }
  }

  // --- Light / Dark theme toggle ---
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

  const savedTheme =
    new URLSearchParams(window.location.search).get("demo_theme") ||
    safeStorageGet("markc-theme") ||
    (window.matchMedia &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light");
  applyTheme(savedTheme);

  if (themeBtn) {
    themeBtn.addEventListener("click", () => {
      const next =
        document.documentElement.getAttribute("data-theme") === "dark"
          ? "light"
          : "dark";
      safeStorageSet("markc-theme", next);
      applyTheme(next);
    });
  }

  // --- Responsive Left TOC (Inline Rail on >= 1240px, Slide-Over Drawer on < 1240px) ---
  const tocEl = document.getElementById("markc-toc");
  const tocToggleBtn = document.getElementById("markc-toc-toggle");
  const tocCloseBtn = document.getElementById("markc-toc-close");
  const tocBackdrop = document.getElementById("markc-toc-backdrop");
  const desktopMql = window.matchMedia("(min-width: 1240px)");

  function closeTocDrawer() {
    document.body.removeAttribute("data-toc-drawer");
    if (tocBackdrop) tocBackdrop.hidden = true;
  }

  function openTocDrawer() {
    document.body.setAttribute("data-toc-drawer", "open");
    if (tocBackdrop) tocBackdrop.hidden = false;
  }

  if (tocToggleBtn && tocEl) {
    tocToggleBtn.addEventListener("click", () => {
      if (desktopMql.matches) {
        const collapsed =
          document.body.getAttribute("data-toc-collapsed") === "true";
        if (collapsed) {
          document.body.removeAttribute("data-toc-collapsed");
        } else {
          document.body.setAttribute("data-toc-collapsed", "true");
        }
      } else {
        const isOpen = document.body.getAttribute("data-toc-drawer") === "open";
        if (isOpen) closeTocDrawer();
        else openTocDrawer();
      }
    });
  }

  if (tocCloseBtn) tocCloseBtn.addEventListener("click", closeTocDrawer);
  if (tocBackdrop) tocBackdrop.addEventListener("click", closeTocDrawer);
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") closeTocDrawer();
  });
  if (desktopMql.addEventListener) {
    desktopMql.addEventListener("change", (e) => {
      if (e.matches) closeTocDrawer();
    });
  }

  // --- Deterministic TOC Scroll-Spy + Reading Progress Hairline ---
  const progressEl = document.getElementById("markc-progress");
  const tocLinks = Array.from(document.querySelectorAll(".markc-toc a"));
  const trackedHeadings = tocLinks
    .map((a) => ({
      link: a,
      el: document.getElementById((a.getAttribute("href") || "").slice(1)),
    }))
    .filter((item) => Boolean(item.el));

  tocLinks.forEach((a) => {
    a.addEventListener("click", () => {
      if (!desktopMql.matches) closeTocDrawer();
    });
  });

  let scrollTicking = false;
  function updateScrollState() {
    scrollTicking = false;

    if (progressEl) {
      const maxScroll =
        document.documentElement.scrollHeight - window.innerHeight;
      const ratio =
        maxScroll > 40 ? Math.min(1, Math.max(0, window.scrollY / maxScroll)) : 0;
      progressEl.style.transform = `scaleX(${ratio.toFixed(4)})`;
    }

    if (trackedHeadings.length > 0) {
      let activeIdx = 0;
      for (let i = 0; i < trackedHeadings.length; i++) {
        if (trackedHeadings[i].el.getBoundingClientRect().top <= 116) {
          activeIdx = i;
        } else {
          break;
        }
      }
      trackedHeadings.forEach((item, idx) => {
        item.link.classList.toggle("is-active", idx === activeIdx);
      });
    }
  }

  window.addEventListener(
    "scroll",
    () => {
      if (!scrollTicking) {
        scrollTicking = true;
        window.requestAnimationFrame(updateScrollState);
      }
    },
    { passive: true },
  );
  updateScrollState();
})();
