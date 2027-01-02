// Shared CSS & lightweight client enhancement JS for Interleaf Docs.
// Visual grammar: Rex Docs layout, typography scale, Matte Sumi Ink code blocks,
// tree-branch sidebar sub-TOC with gliding active rail, instant in-memory router,
// and swift GPU-composited animations in Interleaf Paper/Ink semantic tokens.

export const DOCS_CSS = `/* Interleaf Docs — Uncut Washi Sheet brand & Paper/Ink semantic tokens */
@font-face {
  font-family: "Newsreader";
  src: url("/fonts/Newsreader-Variable.woff2") format("woff2");
  font-weight: 400 700;
  font-style: normal;
  font-display: swap;
}
@font-face {
  font-family: "Newsreader";
  src: url("/fonts/Newsreader-Italic-Variable.woff2") format("woff2");
  font-weight: 400 700;
  font-style: italic;
  font-display: swap;
}
@font-face {
  font-family: "Source Sans 3";
  src: url("/fonts/SourceSans3-Variable.woff2") format("woff2");
  font-weight: 400 700;
  font-style: normal;
  font-display: swap;
}
@font-face {
  font-family: "Helix Mono";
  src: url("/fonts/HelixMono-Regular.woff2") format("woff2");
  font-weight: 400;
  font-style: normal;
  font-display: swap;
}
@font-face {
  font-family: "Helix Mono";
  src: url("/fonts/HelixMono-Medium.woff2") format("woff2");
  font-weight: 500;
  font-style: normal;
  font-display: swap;
}
@font-face {
  font-family: "Helix Mono";
  src: url("/fonts/HelixMono-SemiBold.woff2") format("woff2");
  font-weight: 600;
  font-style: normal;
  font-display: swap;
}
@font-face {
  font-family: "Helix Mono";
  src: url("/fonts/HelixMono-Bold.woff2") format("woff2");
  font-weight: 700;
  font-style: normal;
  font-display: swap;
}
@font-face {
  font-family: "Puritan";
  src: url("/fonts/Puritan-Regular.woff2") format("woff2");
  font-weight: 400;
  font-style: normal;
  font-display: swap;
}
@font-face {
  font-family: "Puritan";
  src: url("/fonts/Puritan-Bold.woff2") format("woff2");
  font-weight: 700;
  font-style: normal;
  font-display: swap;
}
:root {
  color-scheme: light dark;
  --font-display: "Puritan", "Source Sans 3", -apple-system, BlinkMacSystemFont, sans-serif;
  --font-sans: "Source Sans 3", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Helvetica, Arial, sans-serif;
  --font-serif: "Newsreader", Georgia, "Times New Roman", serif;
  --font-mono: "Helix Mono", ui-monospace, "SF Mono", Menlo, Monaco, Consolas, monospace;

  /* Swift, immediate paper-fold motion (DESIGN.md §6) */
  --ease-swift: cubic-bezier(0.16, 1, 0.3, 1);
  --ease-out: cubic-bezier(0.2, 0, 0, 1);
  --dur-instant: 75ms;
  --dur-swift: 120ms;
  --dur-smooth: 150ms;

  /* Typographic scale */
  --text-title: 1.9rem;
  --text-title-lh: 1.14em;
  --text-title-ls: -0.02em;
  --text-heading: 1.2rem;
  --text-heading-lh: 1.28em;
  --text-heading-ls: -0.015em;
  --text-body: 0.96875rem;
  --text-body-lh: 1.6em;
  --text-nav: 0.875rem;
  --text-nav-lh: 1.25em;
  --text-nav-ls: -0.005em;

  /* Layout metrics */
  --nav-height: 3.5rem;
  --docs-top: calc(var(--nav-height) + 2.75rem);
  --measure: clamp(38rem, calc(38rem + (100vw - 90rem) * 0.2667), 46rem);
  --radius-panel: 6px;

  /* Interleaf Paper (light — Uncut Washi Sheet) */
  --color-paper: #fdfcf9;
  --color-paper-soft: #f4f4f2;
  --color-surface: #fffefa;
  --color-ink: #1a1a1a;
  --color-soft: #5c5851;
  --color-muted: #7a746a;
  --color-faint: rgba(26, 26, 26, 0.24);
  --color-rule: rgba(26, 26, 26, 0.13);
  --color-wash: rgba(26, 26, 26, 0.055);
  --color-accent: #c33d29;
  --color-accent-deep: #a32e1d;
  --color-accent-ink: #9d2b1b;
  --color-selection: rgba(195, 61, 41, 0.18);
  --color-ai: #683ea1;
  --color-ok: #1d6840;
  --color-focus: #c33d29;
  --color-edge-top: rgba(26, 26, 26, 0.08);
  --color-edge-bottom: rgba(26, 26, 26, 0.16);
  --shadow-surface: 0 1px 2px rgba(26, 24, 20, 0.05);
  --shadow-search:
    0 0 0 1px rgba(26, 26, 26, 0.14),
    0 12px 28px -8px rgba(26, 24, 20, 0.14),
    0 28px 56px -18px rgba(26, 24, 20, 0.18);

  /* Matte Sumi Ink code block palette (consistent across Paper & Ink) */
  --code-bg: #1b1a18;
  --code-ink: #f2ede2;
  --code-muted: #a8a094;
  --syn-kw: #7db4f0;
  --syn-header: #a8a094;
  --syn-anchor: #f07867;
  --syn-ref: #6bd4df;
  --syn-strongs: #e2b868;
  --syn-str: #8fd18b;
  --syn-op: #f0a169;
  --syn-tag: #f07867;
  --syn-comment: #9b9387;
  --syn-date: #a8a094;
  --syn-fn: #f07867;
  --syn-flag: #7db4f0;
  --syn-ai: #c2a0f2;
  --syn-ok: #6cd09a;

  /* Inline syntax tokens on Paper ground (WCAG AA >= 5.4:1 on #f4f4f2) */
  --isyn-kw: #1f5a99;
  --isyn-header: #5c5851;
  --isyn-anchor: #9d2b1b;
  --isyn-ref: #0f6a74;
  --isyn-strongs: #8c5c19;
  --isyn-str: #25683a;
  --isyn-op: #9c4b14;
  --isyn-tag: #9d2b1b;
  --isyn-date: #5c5851;
  --isyn-ai: #683ea1;
  --isyn-ok: #1d6840;
}

@media (prefers-color-scheme: dark) {
  :root {
    color-scheme: dark;
    /* Interleaf Ink (dark — Matte Sumi Ink) */
    --color-paper: #1b1a18;
    --color-paper-soft: #23211e;
    --color-surface: #23211e;
    --color-ink: #f2ede2;
    --color-soft: #b8b0a3;
    --color-muted: #8f887d;
    --color-faint: rgba(242, 237, 226, 0.24);
    --color-rule: rgba(242, 237, 226, 0.13);
    --color-wash: rgba(242, 237, 226, 0.07);
    --color-accent: #f07867;
    --color-accent-deep: #df6453;
    --color-accent-ink: #f07867;
    --color-selection: rgba(240, 120, 103, 0.26);
    --color-ai: #c2a0f2;
    --color-ok: #6cd09a;
    --color-focus: #f07867;
    --color-edge-top: rgba(242, 237, 226, 0.1);
    --color-edge-bottom: rgba(0, 0, 0, 0.36);
    --shadow-surface: 0 1px 2px rgba(0, 0, 0, 0.24);
    --shadow-search:
      0 0 0 1px rgba(242, 237, 226, 0.14),
      0 12px 28px -8px rgba(0, 0, 0, 0.45),
      0 32px 60px -16px rgba(0, 0, 0, 0.65);
    --code-bg: #141311;
    --isyn-kw: var(--syn-kw);
    --isyn-header: var(--syn-header);
    --isyn-anchor: var(--syn-anchor);
    --isyn-ref: var(--syn-ref);
    --isyn-strongs: var(--syn-strongs);
    --isyn-str: var(--syn-str);
    --isyn-op: var(--syn-op);
    --isyn-tag: var(--syn-tag);
    --isyn-date: var(--syn-date);
    --isyn-ai: var(--syn-ai);
    --isyn-ok: var(--syn-ok);
  }
}

*, *::before, *::after {
  box-sizing: border-box;
  border: 0 solid;
  margin: 0;
  padding: 0;
}

html {
  -webkit-text-size-adjust: 100%;
  tab-size: 2;
  background: var(--color-paper);
  color: var(--color-ink);
  font-family: var(--font-sans);
  scroll-behavior: smooth;
  scroll-padding-top: calc(var(--nav-height) + 1.5rem);
}

body {
  background: var(--color-paper);
  color: var(--color-ink);
  font-family: var(--font-sans);
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  min-height: 100vh;
}

::selection {
  background: var(--color-selection);
}

a {
  color: inherit;
  text-decoration: none;
}

button, input {
  font: inherit;
  color: inherit;
  background: transparent;
}

svg {
  display: block;
  vertical-align: middle;
}

p, li, blockquote {
  text-wrap: pretty;
}

h1, h2, h3 {
  text-wrap: balance;
}

/* Subtle architectural fallback progress hairline (only shown on slow uncached fetches) */
.docs-progress {
  position: fixed;
  top: 0;
  inset-inline: 0;
  height: 2px;
  z-index: 110;
  background: var(--color-accent);
  transform-origin: left center;
  transform: scaleX(0);
  opacity: 0;
  pointer-events: none;
  transition: transform 180ms var(--ease-swift), opacity 120ms var(--ease-out);
  will-change: transform, opacity;
}

.docs-progress.is-loading {
  opacity: 1;
  transform: scaleX(0.72);
}

.docs-progress.is-done {
  opacity: 0;
  transform: scaleX(1);
}

/* =========================================================================
   TOP NAVIGATION BAR (Frosted translucent bar, Rex geometry)
   ========================================================================= */
.docs-nav {
  position: fixed;
  inset-inline: 0;
  top: 0;
  z-index: 90;
  height: var(--nav-height);
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-inline: calc(71px + max(0px, 50% - 60rem));
  letter-spacing: -0.01em;
  background: color-mix(in srgb, var(--color-paper) 84%, transparent);
  -webkit-backdrop-filter: blur(16px) saturate(1.4);
  backdrop-filter: blur(16px) saturate(1.4);
  box-shadow: 0 0.5px 0 var(--color-rule);
}

@media (max-width: 56rem) {
  .docs-nav {
    padding-inline: calc(6px + 1.5rem);
  }
}

.brand-link {
  display: inline-flex;
  align-items: center;
  gap: 0.55rem;
  font-family: var(--font-display);
  font-size: 0.95rem;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-ink);
  transition: opacity var(--dur-instant) var(--ease-out), transform var(--dur-instant) var(--ease-out);
}

.brand-link:hover {
  opacity: 0.82;
}

.brand-link:active {
  transform: scale(0.985);
}

.brand-mark {
  width: 1.5rem;
  height: 1.5rem;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.brand-mark svg {
  width: 1.5rem;
  height: 1.5rem;
}

.nav-links-wrap {
  display: flex;
  align-items: center;
}

.docs-links {
  display: flex;
  align-items: center;
  gap: clamp(1rem, 2.5vw, 1.75rem);
  font-size: 14px;
  line-height: 20px;
  font-weight: 600;
  letter-spacing: -0.005em;
}

.docs-links a {
  color: var(--color-soft);
  transition: color var(--dur-instant) var(--ease-out);
}

.docs-links a:hover,
.docs-links a[aria-current="location"] {
  color: var(--color-ink);
}

.docs-links .ext-arrow {
  margin-left: 0.2em;
  font-size: 0.85em;
  opacity: 0.75;
}

.docs-links a.nav-cta {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 32px;
  border-radius: 4px;
  border: 1px solid var(--color-accent);
  background: var(--color-accent);
  color: #f8f6e7;
  padding: 0 14px;
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  transition:
    background-color var(--dur-instant) var(--ease-out),
    border-color var(--dur-instant) var(--ease-out),
    transform var(--dur-instant) var(--ease-out);
}

.docs-links a.nav-cta:hover {
  background: var(--color-accent-deep);
  border-color: var(--color-accent-deep);
  color: #f8f6e7;
}

.docs-links a.nav-cta:active {
  transform: scale(0.98);
}

@media (prefers-color-scheme: dark) {
  .docs-links a.nav-cta {
    color: #1b1a18;
  }
  .docs-links a.nav-cta:hover {
    color: #1b1a18;
  }
}

.menu-toggle {
  display: none;
  width: 2.5rem;
  height: 2.5rem;
  margin-right: -0.5rem;
  align-items: center;
  justify-content: center;
  border-radius: 9999px;
  cursor: pointer;
  color: var(--color-ink);
  transition: background-color var(--dur-instant) var(--ease-out), transform var(--dur-instant) var(--ease-out);
}

.menu-toggle:hover {
  background: var(--color-wash);
}

.menu-toggle:active {
  transform: scale(0.92);
}

.menu-toggle path {
  transition: transform var(--dur-smooth) var(--ease-swift), opacity var(--dur-swift) var(--ease-out);
  transform-origin: center;
}

.menu-toggle[aria-expanded="true"] .bar-top {
  transform: translateY(2.75px) rotate(45deg);
}

.menu-toggle[aria-expanded="true"] .bar-bottom {
  transform: translateY(-2.75px) rotate(-45deg);
}

/* =========================================================================
   DOCS SHELL & FIXED LEFT SIDEBAR
   ========================================================================= */
.docs-shell {
  margin-inline: auto;
  min-height: 100vh;
  max-width: var(--measure);
  padding: var(--docs-top) 1.5rem 4.5rem;
}

@media (min-width: 46rem) {
  .docs-shell {
    margin-right: auto;
    margin-left: max(15rem, calc(50vw - 18rem));
    padding-right: 2rem;
    padding-left: 0;
  }
}

@media (min-width: 74rem) {
  .docs-shell {
    margin-inline: auto;
    padding-inline: 1rem;
  }
}

.sidebar {
  display: none;
}

@media (min-width: 46rem) {
  .sidebar {
    display: block;
    position: fixed;
    top: var(--nav-height);
    bottom: 0;
    left: clamp(0.5rem, calc(50vw - 33rem), 4rem);
    width: 12.75rem;
    overflow-y: auto;
    scrollbar-width: none;
    padding: 2.5rem 0.5rem 3rem 1rem;
    contain: layout style;
  }
  .sidebar::-webkit-scrollbar {
    display: none;
  }
}

@media (max-width: 45.999rem) {
  .nav-links-wrap {
    display: none;
  }
  .menu-toggle {
    display: inline-flex;
  }
}

/* Crisp architectural search trigger */
.search-trigger {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  width: calc(100% + 0.5rem);
  margin-left: -0.5rem;
  height: 32px;
  padding: 0 0.625rem;
  border-radius: 4px;
  font-size: var(--text-nav);
  font-weight: 500;
  line-height: 1;
  color: var(--color-muted);
  cursor: pointer;
  border: 1px solid var(--color-rule);
  background: var(--color-surface);
  transition:
    border-color var(--dur-instant) var(--ease-out),
    color var(--dur-instant) var(--ease-out),
    background-color var(--dur-instant) var(--ease-out),
    transform var(--dur-instant) var(--ease-out);
}

.search-trigger:hover {
  border-color: var(--color-faint);
  color: var(--color-ink);
  background: var(--color-paper-soft);
}

.search-trigger:active {
  transform: scale(0.985);
}

.search-trigger:focus-visible {
  outline: none;
  border-color: var(--color-focus);
  box-shadow: inset 0 0 0 1px var(--color-focus);
}

.search-trigger svg {
  width: 0.875rem;
  height: 0.875rem;
  flex-shrink: 0;
  color: var(--color-muted);
  transition: color var(--dur-instant) var(--ease-out);
}

.search-trigger:hover svg {
  color: var(--color-ink);
}

.search-trigger kbd {
  margin-left: auto;
  font-family: var(--font-mono);
  font-size: 0.72rem;
  color: var(--color-muted);
}

/* Sidebar navigation groups + collapsible reference sections + animated tree-branch TOC */
.sidebar-nav {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  padding-top: 1.4rem;
  font-size: var(--text-nav);
  line-height: var(--text-nav-lh);
  letter-spacing: var(--text-nav-ls);
}

.nav-group h2 {
  font-size: inherit;
  font-weight: 400;
  color: var(--color-muted);
  padding-bottom: 0.45rem;
}

.nav-group-collapsible {
  border-top: 1px solid color-mix(in srgb, var(--color-rule) 65%, transparent);
  padding-top: 0.55rem;
}

.nav-group-summary {
  list-style: none;
  cursor: pointer;
  user-select: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding-block: 0.25rem;
  color: var(--color-muted);
  font-weight: 500;
  border-radius: 4px;
  transition: color var(--dur-instant) var(--ease-out);
}

.nav-group-summary::-webkit-details-marker {
  display: none;
}

.nav-group-summary:hover,
.nav-group-collapsible[open] > .nav-group-summary {
  color: var(--color-ink);
}

.nav-group-summary:focus-visible {
  outline: 2px solid var(--color-focus);
  outline-offset: 2px;
}

.nav-group-chevron {
  width: 0.85rem;
  height: 0.85rem;
  color: var(--color-muted);
  flex-shrink: 0;
  transition: transform var(--dur-swift) var(--ease-swift), color var(--dur-instant) var(--ease-out);
}

.nav-group-collapsible[open] > .nav-group-summary .nav-group-chevron {
  transform: rotate(90deg);
  color: var(--color-ink);
}

.nav-group-collapsible > ul {
  padding-top: 0.25rem;
}

.nav-group ul {
  list-style: none;
}

.nav-link {
  display: block;
  padding-block: 0.27rem;
  color: var(--color-soft);
  transition: color var(--dur-instant) var(--ease-out), transform var(--dur-instant) var(--ease-out);
}

.nav-link:hover,
.nav-link[aria-current="page"] {
  color: var(--color-ink);
}

.nav-link[aria-current="page"] {
  font-weight: 600;
}

.branch-wrap {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  transition:
    grid-template-rows var(--dur-smooth) var(--ease-swift),
    opacity var(--dur-swift) var(--ease-out);
}

.branch-wrap.is-open {
  grid-template-rows: 1fr;
  opacity: 1;
}

.branch-inner {
  position: relative;
  overflow: hidden;
  min-height: 0;
}

.branch-rail {
  position: absolute;
  left: calc(0.32em - 0.5px);
  top: 0;
  width: 2px;
  height: 1px;
  border-radius: 1px;
  background: var(--color-accent);
  transform-origin: top center;
  transform: translate3d(0, 0, 0) scaleY(0);
  opacity: 0;
  pointer-events: none;
  z-index: 2;
  transition:
    transform var(--dur-swift) var(--ease-swift),
    opacity var(--dur-swift) var(--ease-out);
  will-change: transform, opacity;
}

.branch-rail.is-ready {
  opacity: 1;
}

.branch-list {
  list-style: none;
  padding-bottom: 0.25rem;
  font-size: calc(13em / 14);
  line-height: calc(16em / 13);
}

.branch {
  position: relative;
  padding-left: 1.45em;
}

.branch::before,
.branch::after {
  content: "";
  position: absolute;
  left: 0.32em;
  border: 0 solid var(--color-faint);
  pointer-events: none;
}

.branch::before {
  border-left-width: 1px;
  top: 0;
  bottom: 0;
}

.branch:last-child::before {
  height: 0.923077em;
  bottom: auto;
}

.branch::after {
  border-top-width: 1px;
  width: 0.6em;
  top: 0.923077em;
}

.branch .nav-link {
  padding-block: calc(4em / 13);
  color: var(--color-muted);
  font-weight: 400;
}

.branch .nav-link:hover,
.branch .nav-link.is-active {
  color: var(--color-ink);
}

/* =========================================================================
   MOBILE MENU SHEET (Smooth composited reveal)
   ========================================================================= */
.mobile-menu {
  position: fixed;
  inset: var(--nav-height) 0 0 0;
  z-index: 80;
  background: var(--color-paper);
  overflow-y: auto;
  padding: 1.25rem 1.5rem 3.5rem;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transform: translate3d(0, -8px, 0);
  transition:
    opacity var(--dur-swift) var(--ease-out),
    transform var(--dur-smooth) var(--ease-swift),
    visibility 0s linear var(--dur-smooth);
  will-change: transform, opacity;
}

.mobile-menu.is-open {
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
  transform: translate3d(0, 0, 0);
  transition:
    opacity var(--dur-swift) var(--ease-out),
    transform var(--dur-smooth) var(--ease-swift),
    visibility 0s linear 0s;
}

.mobile-menu .mobile-top-links {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem 1.25rem;
  padding-bottom: 1.25rem;
  margin-bottom: 1.25rem;
  border-bottom: 1px solid var(--color-rule);
  font-size: 0.9375rem;
}

.mobile-menu .mobile-top-links a {
  color: var(--color-soft);
  transition: color var(--dur-instant) var(--ease-out);
}

.mobile-menu .mobile-top-links a:hover {
  color: var(--color-ink);
}

/* =========================================================================
   ARTICLE CONTENT + SWIFT PAGE-TURN ANIMATIONS
   ========================================================================= */
@keyframes doc-enter-fwd {
  from {
    opacity: 0.01;
    transform: translate3d(6px, 0, 0);
  }
  to {
    opacity: 1;
    transform: translate3d(0, 0, 0);
  }
}

@keyframes doc-enter-back {
  from {
    opacity: 0.01;
    transform: translate3d(-6px, 0, 0);
  }
  to {
    opacity: 1;
    transform: translate3d(0, 0, 0);
  }
}

@keyframes doc-enter-up {
  from {
    opacity: 0.01;
    transform: translate3d(0, 5px, 0);
  }
  to {
    opacity: 1;
    transform: translate3d(0, 0, 0);
  }
}

.doc-anim-fwd {
  animation: doc-enter-fwd 135ms var(--ease-swift) both;
}

.doc-anim-back {
  animation: doc-enter-back 135ms var(--ease-swift) both;
}

.doc-anim-up {
  animation: doc-enter-up 135ms var(--ease-swift) both;
}

@keyframes doc-heading-flash {
  0% {
    color: var(--color-accent);
  }
  35% {
    color: var(--color-accent);
  }
  100% {
    color: var(--color-ink);
  }
}

.article {
  color: var(--color-soft);
  font-size: var(--text-body);
  line-height: var(--text-body-lh);
}

.article :where(h1, h2, h3) {
  color: var(--color-ink);
  font-weight: 600;
}

.article h1 {
  font-family: var(--font-display);
  font-weight: 700;
  font-size: var(--text-title);
  line-height: var(--text-title-lh);
  letter-spacing: var(--text-title-ls);
  padding-bottom: 0.5rem;
}

.article h1 .page-section {
  color: var(--color-muted);
  font-weight: 400;
}

.article h1 .page-section-chevron {
  display: inline-block;
  vertical-align: -0.09em;
  width: 0.82em;
  height: 0.82em;
  margin-inline: 0.08em 0.14em;
  stroke-width: 2px;
}

.article h2 {
  font-size: var(--text-heading);
  line-height: var(--text-heading-lh);
  letter-spacing: var(--text-heading-ls);
  padding-top: 2.5rem;
}

.article h3 {
  font-size: var(--text-body);
  line-height: var(--text-heading-lh);
  letter-spacing: -0.01em;
  padding-top: 1.65rem;
}

.article :where(p, ul, ol, pre, blockquote, .table-panel, .code-block) {
  margin-top: 1rem;
}

.article strong {
  font-weight: 500;
  color: var(--color-ink);
}

.article em {
  font-style: italic;
}

.article a {
  color: var(--color-accent-ink);
  font-weight: 500;
  text-decoration: none;
  transition: color var(--dur-instant) var(--ease-out), opacity var(--dur-instant) var(--ease-out);
}

.article a:hover {
  color: var(--color-accent);
}

@media (prefers-color-scheme: dark) {
  .article a:hover {
    opacity: 0.84;
  }
}

.article a > code {
  color: var(--color-accent-ink);
  background: color-mix(in srgb, var(--color-accent) 8%, var(--color-paper-soft));
  transition: background-color var(--dur-instant) var(--ease-out);
}

.article a:hover > code {
  background: color-mix(in srgb, var(--color-accent) 15%, var(--color-paper-soft));
}

.article .heading-link {
  display: inline-block;
  vertical-align: -0.0625rem;
  width: 0.875rem;
  height: 0.875rem;
  margin-left: 0.4rem;
  color: var(--color-muted);
  text-decoration: none;
  opacity: 0;
  transform: translate3d(-2px, 0, 0);
  transition:
    opacity var(--dur-instant) var(--ease-out),
    color var(--dur-instant) var(--ease-out),
    transform var(--dur-swift) var(--ease-swift);
}

.article .heading-link svg {
  width: 100%;
  height: 100%;
}

.article .heading-link:hover {
  color: var(--color-ink);
}

.article :where(h2, h3):hover .heading-link,
.article .heading-link:focus-visible {
  opacity: 1;
  transform: translate3d(0, 0, 0);
}

@media (hover: none) {
  .article .heading-link {
    color: var(--color-faint);
    opacity: 1;
    transform: none;
  }
}

.article .heading-flash {
  animation: doc-heading-flash 420ms var(--ease-swift);
}

.article :where(ul, ol) {
  padding-left: 1.25rem;
}

.article ul {
  list-style: disc outside;
}

.article ol {
  list-style: decimal outside;
}

.article li + li {
  margin-top: 0.375rem;
}

.article li::marker {
  color: var(--color-muted);
}

.article blockquote {
  border-left: 2px solid var(--color-rule);
  padding-left: 1rem;
  color: var(--color-soft);
}

.article blockquote > :first-child {
  margin-top: 0;
}

/* Inline code */
.article code {
  font-family: var(--font-mono);
  letter-spacing: 0;
  color: var(--color-ink);
  background: var(--color-wash);
  border-radius: 0.25rem;
  padding: 0.12em 0.35em;
  font-size: 0.855em;
}

.article :not(pre) > code {
  overflow-wrap: break-word;
  -webkit-box-decoration-break: clone;
  box-decoration-break: clone;
}

/* Matte Sumi Ink code blocks & warm paper table panels (DESIGN.md §1–2) */
.article .table-panel {
  background: var(--color-surface);
  border: 1px solid var(--color-rule);
  border-radius: var(--radius-panel);
}

.article .code-block {
  position: relative;
}

.article .code-block pre {
  margin-top: 0;
  padding: 0.85rem 2.75rem 0.85rem 1.05rem;
  overflow-x: auto;
  font-size: 0.845rem;
  line-height: 1.62;
  background: var(--code-bg);
  color: var(--code-ink);
  border: 1px solid rgba(242, 237, 226, 0.1);
  border-radius: var(--radius-panel);
}

.article .code-block pre code {
  background: transparent;
  padding: 0;
  font-size: inherit;
  color: var(--code-ink);
}

.article .code-block pre:has(> code.language-interleaf),
.article .code-block pre:has(> code.language-leaf) {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

/* Framed live interactive <interleaf-passage> canvas (clear boundary vs docs prose) */
.article .live-demo {
  margin: 1.4rem 0 1.65rem;
  border: 1px solid color-mix(in srgb, var(--color-accent) 30%, var(--color-rule));
  border-radius: var(--radius-panel);
  background: var(--color-surface);
  box-shadow: var(--shadow-surface);
  overflow: hidden;
}

.article .live-demo-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.45rem 1.2rem;
  background: var(--color-paper-soft);
  border-bottom: 1px solid var(--color-rule);
  font-size: 0.75rem;
  line-height: 1.3;
}

@media (prefers-color-scheme: dark) {
  .article .live-demo-head {
    background: color-mix(in srgb, var(--color-ink) 5%, var(--color-surface));
  }
}

.article .live-demo-tag {
  font-family: var(--font-mono);
  font-weight: 500;
  color: var(--color-accent-ink);
}

.article .live-demo-meta {
  font-size: 0.69rem;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--color-muted);
}

.article interleaf-passage {
  display: block;
  --il-bg: transparent;
  --il-max-width: 100%;
  --il-font-sans: var(--font-sans);
  --il-font-serif: var(--font-serif);
  --il-font-mono: var(--font-mono);
  --il-ink: var(--color-ink);
  --il-ink-soft: var(--color-soft);
  --il-ink-faint: var(--color-muted);
  --il-border: var(--color-rule);
  --il-accent: var(--color-accent);
  --il-accent-ink: var(--color-accent-ink);
  --il-ai: var(--color-ai);
  --il-ok: var(--color-ok);
  --il-raw-bg: var(--code-bg);
  --il-raw-ink: var(--code-ink);
}

.article .live-demo interleaf-passage::part(sheet) {
  border-top: 0;
  border-bottom: 0;
}

.article .live-demo interleaf-passage::part(doc-header),
.article .live-demo interleaf-passage::part(block),
.article .live-demo interleaf-passage::part(bar),
.article .live-demo interleaf-passage::part(panel-notes),
.article .live-demo interleaf-passage::part(panel-xrefs),
.article .live-demo interleaf-passage::part(panel-reads),
.article .live-demo interleaf-passage::part(panel-chains) {
  padding-inline: 1.2rem;
}

.article .live-demo interleaf-passage::part(block) {
  padding-top: 1.05rem;
}

.article .live-demo interleaf-passage::part(raw-code),
.article .live-demo interleaf-passage::part(raw-editor) {
  padding-inline: 1.2rem;
}

.article .live-demo interleaf-passage:not(:defined) pre {
  margin-top: 0;
  padding: 0.95rem 1.2rem;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-family: var(--font-mono);
  font-size: 0.845rem;
  line-height: 1.62;
  background: var(--code-bg);
  color: var(--code-ink);
  border: 0;
  border-radius: 0;
}

/* Pure <interleaf-passage> preset switcher & standalone Part II Query Playground */
.article .live-demo-head.is-presets-head {
  flex-wrap: wrap;
  padding: 0.5rem 1.2rem;
}

.wb-presets {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
}

.wb-preset-btn,
.wb-qchip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 28px;
  padding: 0 10px;
  border-radius: 4px;
  border: 1px solid var(--color-rule);
  background: var(--color-surface);
  color: var(--color-soft);
  font-family: var(--font-sans);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color var(--dur-instant) var(--ease-out),
    border-color var(--dur-instant) var(--ease-out),
    color var(--dur-instant) var(--ease-out);
}

.wb-preset-btn:hover,
.wb-qchip:hover {
  color: var(--color-ink);
  border-color: var(--color-faint);
}

.wb-preset-btn[aria-pressed="true"] {
  background: var(--color-accent);
  border-color: var(--color-accent);
  color: #f8f6e7;
}

@media (prefers-color-scheme: dark) {
  .wb-preset-btn[aria-pressed="true"] {
    color: #1b1a18;
  }
}

.wb-qchip[aria-pressed="true"] {
  background: color-mix(in srgb, var(--color-accent) 11%, var(--color-surface));
  border-color: color-mix(in srgb, var(--color-accent) 45%, var(--color-rule));
  color: var(--color-accent-ink);
}

.wb-preset-btn:focus-visible,
.wb-qchip:focus-visible {
  outline: none;
  border-color: var(--color-focus);
  box-shadow: inset 0 0 0 1px var(--color-focus);
}

.article .query-demo {
  margin: 1.15rem 0 1.65rem;
  border: 1px solid var(--color-rule);
  border-radius: var(--radius-panel);
  background: var(--color-surface);
  box-shadow: var(--shadow-surface);
  overflow: hidden;
}

.query-demo-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.45rem 1.2rem;
  background: var(--color-paper-soft);
  border-bottom: 1px solid var(--color-rule);
  font-size: 0.75rem;
  line-height: 1.3;
}

@media (prefers-color-scheme: dark) {
  .query-demo-head {
    background: color-mix(in srgb, var(--color-ink) 5%, var(--color-surface));
  }
}

.query-demo-title {
  font-weight: 600;
  color: var(--color-ink);
}

.query-demo-body {
  padding: 0.85rem 1.2rem 0.75rem;
}

.query-sample-details {
  border-top: 1px solid var(--color-rule);
}

.query-sample-summary {
  list-style: none;
  cursor: pointer;
  user-select: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.45rem 1.2rem;
  background: var(--color-paper-soft);
  font-size: 0.74rem;
  font-weight: 500;
  color: var(--color-muted);
  transition: color var(--dur-instant) var(--ease-out);
}

@media (prefers-color-scheme: dark) {
  .query-sample-summary {
    background: color-mix(in srgb, var(--color-ink) 4%, var(--color-surface));
  }
}

.query-sample-summary::-webkit-details-marker {
  display: none;
}

.query-sample-summary:hover,
.query-sample-details[open] > .query-sample-summary {
  color: var(--color-ink);
}

.query-sample-details[open] > .query-sample-summary .nav-group-chevron {
  transform: rotate(90deg);
  color: var(--color-ink);
}

.article pre.query-sample-pre {
  margin-top: 0;
  padding: 0.85rem 1.2rem;
  overflow-x: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 0.8rem;
  line-height: 1.6;
  background: var(--code-bg);
  color: var(--code-ink);
  border-top: 1px solid rgba(242, 237, 226, 0.08);
  border-radius: 0;
}

.article pre.query-sample-pre code {
  background: transparent;
  padding: 0;
  color: var(--code-ink);
}

.live-query-bar {
  display: flex;
  align-items: center;
  gap: 0.55rem;
}

.live-query-label {
  font-family: var(--font-mono);
  font-size: 0.72rem;
  font-weight: 600;
  color: var(--color-muted);
  flex-shrink: 0;
}

.live-query-input {
  flex: 1;
  min-width: 0;
  height: 32px;
  padding: 0 0.65rem;
  border: 1px solid var(--color-rule);
  border-radius: 4px;
  background: var(--color-paper);
  color: var(--color-ink);
  font-family: var(--font-mono);
  font-size: 0.8125rem;
  caret-color: var(--color-accent);
}

.live-query-input:focus {
  outline: none;
  border-color: var(--color-focus);
  box-shadow: inset 0 0 0 1px var(--color-focus);
}

@media (max-width: 47.5rem) {
  .live-query-input {
    font-size: 16px;
  }
}

.live-query-count {
  font-family: var(--font-mono);
  font-size: 0.74rem;
  font-variant-numeric: tabular-nums;
  color: var(--color-muted);
  white-space: nowrap;
  flex-shrink: 0;
}

.live-query-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
  margin-top: 0.5rem;
}

.article ul.live-query-results {
  list-style: none;
  padding-left: 0;
  margin-top: 0.6rem;
  border-top: 1px solid color-mix(in srgb, var(--color-rule) 65%, transparent);
}

.article ul.live-query-results li + li {
  margin-top: 0;
  border-top: 1px solid color-mix(in srgb, var(--color-rule) 55%, transparent);
}

.live-query-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.35rem 0.65rem;
  padding: 0.42rem 0;
  font-size: 0.825rem;
  line-height: 1.45;
}

.live-query-kind {
  font-family: var(--font-mono);
  font-size: 0.7rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--color-muted);
  min-width: 3.1rem;
}

.live-query-ref {
  font-family: var(--font-mono);
  font-size: 0.775rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--color-accent-ink);
}

.live-query-summary {
  flex: 1;
  min-width: 11rem;
  color: var(--color-ink);
}

.live-query-prov {
  font-family: var(--font-mono);
  font-size: 0.72rem;
  color: var(--color-muted);
  margin-left: auto;
}

.live-query-prov.is-ai {
  color: var(--color-ai);
  font-weight: 500;
}

.live-query-prov.is-ok {
  color: var(--color-ok);
  font-weight: 500;
}

.live-query-empty,
.live-query-err {
  padding: 0.45rem 0 0.1rem;
  font-family: var(--font-mono);
  font-size: 0.775rem;
  color: var(--color-muted);
}

.live-query-err {
  color: var(--color-accent-ink);
}

.article .copy-code {
  position: absolute;
  top: 0.5rem;
  right: 0.5rem;
  width: 1.75rem;
  height: 1.75rem;
  border-radius: 4px;
  border: 1px solid rgba(242, 237, 226, 0.16);
  background: rgba(242, 237, 226, 0.06);
  color: var(--code-muted);
  display: grid;
  place-items: center;
  cursor: pointer;
  transition:
    color var(--dur-instant) var(--ease-out),
    background-color var(--dur-instant) var(--ease-out),
    border-color var(--dur-instant) var(--ease-out),
    transform var(--dur-instant) var(--ease-out);
}

.article .copy-code:hover {
  color: var(--code-ink);
  background: rgba(242, 237, 226, 0.14);
  border-color: rgba(242, 237, 226, 0.3);
}

.article .copy-code:active {
  transform: scale(0.92);
}

.article .copy-code:focus-visible {
  outline: none;
  border-color: var(--code-ink);
  box-shadow: inset 0 0 0 1px var(--code-ink);
  color: var(--code-ink);
}

.article .copy-code[data-copied] {
  border-color: rgba(108, 208, 154, 0.45);
  background: rgba(108, 208, 154, 0.12);
}

.article .copy-code svg {
  width: 0.95rem;
  height: 0.95rem;
}

.article .copy-code .copy-idle,
.article .copy-code .copy-done {
  transform-box: fill-box;
  transform-origin: center;
  transition:
    opacity var(--dur-swift) var(--ease-out),
    transform var(--dur-swift) var(--ease-swift);
}

.article .copy-code .copy-idle {
  opacity: 1;
  transform: scale(1);
}

.article .copy-code .copy-done {
  opacity: 0;
  transform: scale(0.65);
  color: var(--syn-ok);
}

.article .copy-code[data-copied] .copy-idle {
  opacity: 0;
  transform: scale(0.65);
}

.article .copy-code[data-copied] .copy-done {
  opacity: 1;
  transform: scale(1);
}

/* Syntax token spans (Matte Sumi Ink ground) */
.tok-kw { color: var(--syn-kw); font-weight: 500; }
.tok-header { color: var(--syn-header); font-weight: 500; }
.tok-anchor { color: var(--syn-anchor); font-weight: 600; }
.tok-ref { color: var(--syn-ref); }
.tok-strongs { color: var(--syn-strongs); font-weight: 500; }
.tok-str { color: var(--syn-str); }
.tok-op { color: var(--syn-op); }
.tok-tag { color: var(--syn-tag); }
.tok-comment { color: var(--syn-comment); }
.tok-date { color: var(--syn-date); }
.tok-fn { color: var(--syn-fn); }
.tok-flag { color: var(--syn-flag); }
.tok-ai { color: var(--syn-ai); }
.tok-ok { color: var(--syn-ok); }
.tok-punct { color: var(--code-muted); }

/* Inline syntax-highlighted .leaf / query spans on Paper & Ink */
.article code.code-hl .tok-kw { color: var(--isyn-kw); }
.article code.code-hl .tok-header { color: var(--isyn-header); }
.article code.code-hl .tok-anchor { color: var(--isyn-anchor); }
.article code.code-hl .tok-ref { color: var(--isyn-ref); }
.article code.code-hl .tok-strongs { color: var(--isyn-strongs); }
.article code.code-hl .tok-str { color: var(--isyn-str); }
.article code.code-hl .tok-op { color: var(--isyn-op); }
.article code.code-hl .tok-tag { color: var(--isyn-tag); }
.article code.code-hl .tok-date { color: var(--isyn-date); }
.article code.code-hl .tok-ai { color: var(--isyn-ai); }
.article code.code-hl .tok-ok { color: var(--isyn-ok); }
.article code.code-hl .tok-punct { color: var(--isyn-header); }

/* Tables */
.article .table-panel {
  width: 100%;
  margin-bottom: 1.4rem;
  overflow-x: auto;
}

.article table {
  border-collapse: collapse;
  width: 100%;
  font-size: var(--text-nav);
  line-height: 1.48;
}

.article :where(th, td) {
  vertical-align: baseline;
  padding: 0.52rem 0.875rem;
  text-align: left;
}

.article :where(th, td) + :where(th, td) {
  border-left: 1px solid color-mix(in srgb, var(--color-rule) 45%, transparent);
}

.article th {
  font-weight: 600;
  font-size: 0.76rem;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--color-soft);
  background: var(--color-paper-soft);
  border-bottom: 1px solid var(--color-rule);
  white-space: nowrap;
}

.article tbody tr + tr td {
  border-top: 1px solid color-mix(in srgb, var(--color-rule) 55%, transparent);
}

.article td {
  color: var(--color-soft);
}

.article td:first-child {
  white-space: nowrap;
  color: var(--color-ink);
  font-weight: 500;
}

.article :where(th, td) code,
.article td a {
  white-space: nowrap;
}

/* =========================================================================
   PREVIOUS / NEXT + QUIET MARKDOWN FOOTER
   ========================================================================= */
.doc-pager {
  margin-top: 3.25rem;
  padding-top: 1.5rem;
  border-top: 1px solid var(--color-rule);
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 1rem;
}

.pager-link {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  text-decoration: none;
  padding: 0.65rem 0.85rem;
  border-radius: var(--radius-panel);
  border: 1px solid transparent;
  transition:
    background-color var(--dur-instant) var(--ease-out),
    border-color var(--dur-instant) var(--ease-out),
    transform var(--dur-instant) var(--ease-out);
}

.pager-link:hover {
  background: var(--color-wash);
  border-color: var(--color-rule);
}

.pager-link:active {
  transform: scale(0.99);
}

.pager-link.is-next {
  text-align: right;
  grid-column: 2;
}

.pager-label {
  font-size: 0.75rem;
  color: var(--color-muted);
}

.pager-title {
  font-size: var(--text-nav);
  font-weight: 500;
  color: var(--color-ink);
  transition: transform var(--dur-swift) var(--ease-swift);
}

.pager-link:hover .pager-title {
  transform: translate3d(-2px, 0, 0);
}

.pager-link.is-next:hover .pager-title {
  transform: translate3d(2px, 0, 0);
}

.doc-footer {
  margin-top: 1.5rem;
  padding-top: 1.1rem;
  border-top: 1px solid color-mix(in srgb, var(--color-rule) 55%, transparent);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.65rem 1.25rem;
  font-size: 0.8125rem;
  color: var(--color-muted);
}

.doc-footer-links {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 1.1rem;
}

.doc-footer a {
  color: var(--color-muted);
  text-decoration: none;
  transition: color var(--dur-instant) var(--ease-out);
}

.doc-footer a:hover {
  color: var(--color-ink);
}

/* =========================================================================
   SEARCH DIALOG (Native <dialog>, swift open/close animations)
   ========================================================================= */
@keyframes dialog-in {
  from {
    opacity: 0;
    transform: translate3d(0, -6px, 0) scale(0.985);
  }
  to {
    opacity: 1;
    transform: translate3d(0, 0, 0) scale(1);
  }
}

@keyframes dialog-out {
  from {
    opacity: 1;
    transform: translate3d(0, 0, 0) scale(1);
  }
  to {
    opacity: 0;
    transform: translate3d(0, -4px, 0) scale(0.988);
  }
}

@keyframes backdrop-in {
  from { opacity: 0; }
  to { opacity: 1; }
}

@keyframes backdrop-out {
  from { opacity: 1; }
  to { opacity: 0; }
}

dialog.search-dialog {
  --panel: var(--color-surface);
  --hover: color-mix(in srgb, var(--color-accent) 9%, var(--panel));
  --mark: color-mix(in srgb, var(--color-accent) 20%, transparent);
  margin: 12vh auto auto;
  width: min(33rem, calc(100vw - 2rem));
  max-height: min(36rem, 76vh);
  border: 1px solid var(--color-faint);
  border-radius: 8px;
  background: var(--panel);
  color: var(--color-ink);
  box-shadow: var(--shadow-search);
  overflow: hidden;
  padding: 0;
  will-change: transform, opacity;
}

dialog.search-dialog[open] {
  animation: dialog-in 125ms var(--ease-swift) both;
}

dialog.search-dialog[data-closing="true"] {
  animation: dialog-out 90ms var(--ease-out) both;
  pointer-events: none;
}

dialog.search-dialog::backdrop {
  background: rgba(24, 23, 22, 0.22);
  -webkit-backdrop-filter: blur(2px);
  backdrop-filter: blur(2px);
}

dialog.search-dialog[open]::backdrop {
  animation: backdrop-in 120ms var(--ease-out) both;
}

dialog.search-dialog[data-closing="true"]::backdrop {
  animation: backdrop-out 90ms var(--ease-out) both;
}

@media (prefers-color-scheme: dark) {
  dialog.search-dialog::backdrop {
    background: rgba(0, 0, 0, 0.52);
  }
}

.search-inner {
  display: flex;
  flex-direction: column;
  max-height: min(36rem, 76vh);
}

.search-head {
  display: flex;
  align-items: center;
  gap: 0.8rem;
  padding: 0 1.0625rem;
  border-bottom: 1px solid var(--color-rule);
}

.search-head svg {
  width: 1.25rem;
  height: 1.25rem;
  color: var(--color-muted);
  flex-shrink: 0;
}

.search-input {
  height: 3.15rem;
  min-width: 0;
  flex: 1;
  font-size: 1.15rem;
  letter-spacing: -0.01em;
  caret-color: var(--color-accent);
  outline: none;
}

.search-input::placeholder {
  color: var(--color-muted);
}

.search-esc {
  cursor: pointer;
  font-size: 0.85rem;
  color: var(--color-muted);
  padding: 0.2rem 0.45rem;
  border-radius: 4px;
  transition: color var(--dur-instant) var(--ease-out), background-color var(--dur-instant) var(--ease-out);
}

.search-esc:hover {
  color: var(--color-ink);
  background: var(--color-wash);
}

.search-results {
  list-style: none;
  overflow-y: auto;
  padding: 0.5rem;
  scrollbar-width: thin;
}

.search-results:empty {
  display: none;
}

.search-empty {
  padding: 1.5rem 1rem;
  text-align: center;
  font-size: var(--text-nav);
  color: var(--color-muted);
}

.search-item a {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.625rem 0.75rem;
  border-radius: 4px;
  transition: background-color 60ms var(--ease-out);
}

.search-item[aria-selected="true"] a,
.search-item a:hover {
  background: var(--hover);
}

.search-item-body {
  min-width: 0;
}

.search-item-title {
  font-size: var(--text-nav);
  font-weight: 500;
  color: var(--color-ink);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
}

.search-item-section {
  font-weight: 400;
  color: var(--color-muted);
}

.search-item-snippet {
  margin-top: 0.2rem;
  font-size: 0.8125rem;
  line-height: 1.4;
  color: var(--color-soft);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.search-item mark {
  background: var(--mark);
  color: var(--color-ink);
  border-radius: 0.1875rem;
  padding-inline: 0.12rem;
}

.search-enter {
  font-size: 0.85rem;
  color: var(--color-muted);
  opacity: 0;
  transform: translate3d(-3px, 0, 0);
  flex-shrink: 0;
  padding-top: 0.1rem;
  transition:
    opacity var(--dur-instant) var(--ease-out),
    transform var(--dur-swift) var(--ease-swift);
}

.search-item[aria-selected="true"] .search-enter {
  opacity: 1;
  transform: translate3d(0, 0, 0);
}

.search-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.55rem 1.0625rem;
  border-top: 1px solid var(--color-rule);
  font-size: 0.75rem;
  color: var(--color-muted);
}

a:focus-visible,
button:focus-visible {
  outline: 2px solid var(--color-focus);
  outline-offset: 2px;
}

.docs-links a.nav-cta:focus-visible,
.pager-link:focus-visible {
  outline: none;
  border-color: var(--color-focus);
  box-shadow: inset 0 0 0 1px var(--color-focus);
}

.docs-links a.nav-cta:focus-visible {
  border-color: var(--color-ink);
  box-shadow: inset 0 0 0 1px var(--color-ink);
}

@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}
`;

export const DOCS_JS = `(() => {
  const dialog = document.getElementById("docs-search-dialog");
  const input = document.getElementById("docs-search-input");
  const list = document.getElementById("docs-search-results");
  const triggers = document.querySelectorAll("[data-open-search]");
  const closeBtn = document.getElementById("docs-search-close");
  const menuBtn = document.getElementById("docs-menu-toggle");
  const mobileMenu = document.getElementById("docs-mobile-menu");
  const articleEl = document.getElementById("docs-article");
  const pagerSlot = document.getElementById("docs-pager-slot");
  const progressBar = document.getElementById("docs-progress");
  const sidebarEl = document.querySelector(".sidebar");
  const reducedMotionMq = window.matchMedia("(prefers-reduced-motion: reduce)");

  const siteOrigin = (document.body.dataset.siteOrigin || window.location.origin).replace(/\\/+$/, "");
  const docsVer = document.body.dataset.docsVer || "";
  const docsVerQuery = docsVer ? "?v=" + encodeURIComponent(docsVer) : "";
  let currentSlug = document.body.dataset.docSlug || "learn-in-y-minutes";
  let defaultSlug = "learn-in-y-minutes";
  let activeView = "docs";
  let lastDocsTitle = document.title;
  document.documentElement.dataset.ilActiveView = "docs";

  // Preloaded in-memory caches (zero network wait after initial load)
  let pagesData = null;
  let pagesPromise = null;
  let searchEntries = null;
  let searchPromise = null;

  let activeIdx = 0;
  let rendered = [];
  let closingTimer = null;
  let navSeq = 0;

  // Scroll-spy state (cached heading positions + rAF, zero layout thrash)
  let spySections = [];
  let spyRail = null;
  let spyTicking = false;
  let activeSpySection = null;

  function prefersReducedMotion() {
    return reducedMotionMq.matches;
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function loadPages() {
    if (pagesData) return Promise.resolve(pagesData);
    if (!pagesPromise) {
      pagesPromise = fetch("/docs/pages.json" + docsVerQuery, { credentials: "same-origin" })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data && data.pages) {
            pagesData = data;
            if (data.defaultSlug) defaultSlug = data.defaultSlug;
          }
          return pagesData;
        })
        .catch(() => null);
    }
    return pagesPromise;
  }

  function normalizeSearch(raw) {
    if (!Array.isArray(raw)) return [];
    return raw.map((e) => ({
      e,
      p: (e.page || "").toLowerCase(),
      h: (e.heading || "").toLowerCase(),
      t: (e.text || "").toLowerCase(),
    }));
  }

  function loadIndex() {
    if (searchEntries) return Promise.resolve(searchEntries);
    if (!searchPromise) {
      searchPromise = fetch("/docs/search.json" + docsVerQuery, { credentials: "same-origin" })
        .then((r) => (r.ok ? r.json() : []))
        .then((raw) => {
          searchEntries = normalizeSearch(raw);
          return searchEntries;
        })
        .catch(() => []);
    }
    return searchPromise;
  }

  function hydrateEmbeds() {
    if (!document.querySelector("interleaf-passage, [data-live-query]")) return;
    import("/docs/docs-embed.js" + docsVerQuery)
      .then((mod) => mod && typeof mod.hydrateDocsEmbeds === "function" && mod.hydrateDocsEmbeds())
      .catch(() => {});
  }

  // Eagerly warm both bundles right after HTML parse so navigation & ⌘K are 0ms
  loadPages();
  loadIndex();
  hydrateEmbeds();

  // =========================================================================
  // INSTANT SOFT ROUTER (< 16ms navigation across all /docs/* pages)
  // =========================================================================
  function parseDocsUrl(href) {
    if (!href) return null;
    let url;
    try {
      url = new URL(href, window.location.href);
    } catch {
      return null;
    }
    if (url.origin !== window.location.origin) return null;
    const clean = url.pathname.replace(/\\/+$/, "");
    if (clean === "/docs") {
      return { slug: defaultSlug, hash: url.hash, url };
    }
    if (!clean.startsWith("/docs/")) return null;
    const rest = clean.slice(6);
    if (!rest || /\\.[a-z0-9]+$/i.test(rest)) return null;
    return { slug: rest, hash: url.hash, url };
  }

  function renderPagerHtml(page) {
    if (!page.prev && !page.next) return "";
    const prevHtml = page.prev
      ? '<a class="pager-link" href="/docs/' +
        escapeHtml(page.prev.slug) +
        '"><span class="pager-label">Previous</span><span class="pager-title">' +
        escapeHtml(page.prev.title) +
        "</span></a>"
      : "";
    const nextHtml = page.next
      ? '<a class="pager-link is-next" href="/docs/' +
        escapeHtml(page.next.slug) +
        '"><span class="pager-label">Next</span><span class="pager-title">' +
        escapeHtml(page.next.title) +
        "</span></a>"
      : "";
    return '<nav class="doc-pager" aria-label="Pagination">' + prevHtml + nextHtml + "</nav>";
  }

  function buildBranchWrap(slug, headings) {
    if (!headings || !headings.length) return null;
    const href = "/docs/" + slug;
    const wrap = document.createElement("div");
    wrap.className = "branch-wrap";
    wrap.setAttribute("data-branch-slug", slug);
    wrap.innerHTML =
      '<div class="branch-inner"><span class="branch-rail" aria-hidden="true"></span><ul class="branch-list">' +
      headings
        .map(
          (h) =>
            '<li class="branch"><a href="' +
            escapeHtml(href + "#" + h.id) +
            '" class="nav-link">' +
            escapeHtml(h.text) +
            "</a></li>",
        )
        .join("") +
      "</ul></div>";
    return wrap;
  }

  function syncSidebar(page) {
    // Update desktop & mobile active links
    document.querySelectorAll('.sidebar-nav a[aria-current="page"]').forEach((a) => {
      a.removeAttribute("aria-current");
    });
    document.querySelectorAll('li[data-nav-slug="' + page.slug + '"] > a.nav-link').forEach((a) => {
      a.setAttribute("aria-current", "page");
      const groupDetails = a.closest("details.nav-group-collapsible");
      if (groupDetails) groupDetails.open = true;
    });
    if (!page.section) {
      document.querySelectorAll("details.nav-group-collapsible[open]").forEach((d) => {
        if (!d.querySelector('a[aria-current="page"]')) d.open = false;
      });
    }

    if (!sidebarEl) return;

    // Collapse outgoing branch accordions smoothly
    sidebarEl.querySelectorAll(".branch-wrap").forEach((wrap) => {
      const parentLi = wrap.closest("li[data-nav-slug]");
      if (parentLi && parentLi.getAttribute("data-nav-slug") === page.slug) return;
      wrap.classList.remove("is-open");
      setTimeout(() => {
        if (!wrap.classList.contains("is-open") && wrap.parentNode) wrap.remove();
      }, prefersReducedMotion() ? 0 : 170);
    });

    // Expand incoming branch accordion
    const activeLi = sidebarEl.querySelector('li[data-nav-slug="' + page.slug + '"]');
    if (activeLi) {
      let existing = activeLi.querySelector(".branch-wrap");
      if (!existing && page.headings && page.headings.length) {
        existing = buildBranchWrap(page.slug, page.headings);
        if (existing) {
          activeLi.appendChild(existing);
          if (prefersReducedMotion()) {
            existing.classList.add("is-open");
          } else {
            // Double rAF guarantees initial 0fr frame before transitioning to 1fr
            requestAnimationFrame(() => {
              requestAnimationFrame(() => {
                if (existing && existing.isConnected) {
                  existing.classList.add("is-open");
                  setTimeout(refreshSpyLayout, 160);
                }
              });
            });
          }
        }
      } else if (existing) {
        existing.classList.add("is-open");
      }

      // Gently ensure active item stays visible in sidebar without ever scrolling the page
      const rect = activeLi.getBoundingClientRect();
      const sRect = sidebarEl.getBoundingClientRect();
      if (rect.top < sRect.top + 36) {
        const nextTop = Math.max(0, sidebarEl.scrollTop - (sRect.top + 36 - rect.top));
        sidebarEl.scrollTo({ top: nextTop, behavior: prefersReducedMotion() ? "instant" : "smooth" });
      } else if (rect.bottom > sRect.bottom - 36) {
        const nextTop = sidebarEl.scrollTop + (rect.bottom - (sRect.bottom - 36));
        sidebarEl.scrollTo({ top: nextTop, behavior: prefersReducedMotion() ? "instant" : "smooth" });
      }
    }
  }

  function flashHeading(el) {
    if (!el) return;
    el.classList.remove("heading-flash");
    void el.offsetWidth;
    el.classList.add("heading-flash");
  }

  function scrollToHash(hash, smooth) {
    if (!hash || hash === "#") return false;
    let id = hash.slice(1);
    try {
      id = decodeURIComponent(id);
    } catch {
      // Keep raw id
    }
    const target = document.getElementById(id);
    if (!target) return false;
    const navOffset = 80;
    const top = Math.max(0, target.getBoundingClientRect().top + window.scrollY - navOffset);
    window.scrollTo({ top, behavior: smooth && !prefersReducedMotion() ? "smooth" : "instant" });
    flashHeading(target);
    return true;
  }

  function applyPage(page, opts) {
    const prevSlug = currentSlug;
    currentSlug = page.slug;
    document.body.dataset.docSlug = page.slug;

    // Direction based on doc reading order
    let animClass = "doc-anim-up";
    if (pagesData && Array.isArray(pagesData.order)) {
      const fromIdx = pagesData.order.indexOf(prevSlug);
      const toIdx = pagesData.order.indexOf(page.slug);
      if (fromIdx !== -1 && toIdx !== -1 && fromIdx !== toIdx) {
        animClass = toIdx > fromIdx ? "doc-anim-fwd" : "doc-anim-back";
      }
    }

    // Swap article content + preserve Declarative Shadow DOM on SPA transitions
    if (articleEl) {
      articleEl.className = "article" + (page.reference ? " reference-page " + page.reference : "");
      if (typeof articleEl.setHTMLUnsafe === "function") {
        articleEl.setHTMLUnsafe(page.html);
      } else {
        articleEl.innerHTML = page.html;
        articleEl.querySelectorAll("template[shadowrootmode]").forEach((tpl) => {
          const host = tpl.parentElement;
          if (host && !host.shadowRoot) {
            try {
              host.attachShadow({ mode: "open" }).appendChild(tpl.content);
            } catch {}
          }
          tpl.remove();
        });
      }
      if (!prefersReducedMotion()) {
        void articleEl.offsetWidth;
        articleEl.classList.add(animClass);
      }
    }

    if (pagerSlot) {
      pagerSlot.innerHTML = renderPagerHtml(page);
    }

    // Sync document metadata & footer links
    const titleBase = page.seoTitle || page.title;
    const fullTitle = titleBase.includes("Interleaf") ? titleBase : titleBase + " · Interleaf Docs";
    document.title = fullTitle;
    const descMeta = document.querySelector('meta[name="description"]');
    if (descMeta && page.description) descMeta.setAttribute("content", page.description);
    const canon = document.querySelector('link[rel="canonical"]');
    if (canon) canon.setAttribute("href", siteOrigin + "/docs/" + page.slug);
    const mdHref = "/docs/" + page.slug + ".md";
    const altMd = document.querySelector('link[rel="alternate"][type="text/markdown"]');
    if (altMd) altMd.setAttribute("href", mdHref);
    const mdFooter = document.querySelector("[data-doc-md]");
    if (mdFooter) mdFooter.setAttribute("href", mdHref);
    const editFooter = document.querySelector("[data-doc-edit]");
    if (editFooter) {
      editFooter.setAttribute(
        "href",
        "https://github.com/dpshde/interleaf/blob/main/" + (page.sourcePath || "docs/" + page.slug + ".md"),
      );
    }

    // Sync sidebar + sub-TOC
    syncSidebar(page);

    // Close mobile menu immediately if open
    if (mobileMenu && mobileMenu.classList.contains("is-open")) {
      mobileMenu.classList.remove("is-open");
      if (menuBtn) menuBtn.setAttribute("aria-expanded", "false");
      document.body.style.overflow = "";
    }

    // Scroll position: instant jump on cross-page nav (never slow-scrolling old page height)
    if (opts.hash) {
      if (!scrollToHash(opts.hash, false)) {
        window.scrollTo({ top: 0, behavior: "instant" });
      }
    } else if (!opts.preserveScroll) {
      window.scrollTo({ top: 0, behavior: "instant" });
    }

    rebuildSpy();
    hydrateEmbeds();
  }

  function showProgressDelayed() {
    if (!progressBar) return () => {};
    let shown = false;
    const timer = setTimeout(() => {
      shown = true;
      progressBar.classList.remove("is-done");
      progressBar.classList.add("is-loading");
    }, 60);
    return () => {
      clearTimeout(timer);
      if (shown) {
        progressBar.classList.remove("is-loading");
        progressBar.classList.add("is-done");
        setTimeout(() => progressBar.classList.remove("is-done"), 180);
      }
    };
  }

  function navigateTo(href, { push = true } = {}) {
    const parsed = parseDocsUrl(href);
    if (!parsed) {
      window.location.href = href;
      return;
    }

    // Same-page hash navigation
    if (parsed.slug === currentSlug) {
      const targetUrl = "/docs/" + parsed.slug + parsed.hash;
      if (push && window.location.pathname + window.location.hash !== targetUrl) {
        history.pushState({ slug: parsed.slug }, "", targetUrl);
      }
      if (parsed.hash) {
        scrollToHash(parsed.hash, true);
      } else {
        window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? "instant" : "smooth" });
      }
      if (mobileMenu && mobileMenu.classList.contains("is-open")) {
        mobileMenu.classList.remove("is-open");
        if (menuBtn) menuBtn.setAttribute("aria-expanded", "false");
        document.body.style.overflow = "";
      }
      return;
    }

    // Fast synchronous path when pages.json is already in memory (0ms wait!)
    if (pagesData && pagesData.pages[parsed.slug]) {
      const targetUrl = "/docs/" + parsed.slug + parsed.hash;
      if (push) history.pushState({ slug: parsed.slug }, "", targetUrl);
      applyPage(pagesData.pages[parsed.slug], { hash: parsed.hash, preserveScroll: false });
      return;
    }

    // First-50ms edge case: await in-flight pages.json before falling back
    const seq = ++navSeq;
    const stopProgress = showProgressDelayed();
    loadPages().then((bundle) => {
      stopProgress();
      if (seq !== navSeq) return;
      const page = bundle && bundle.pages && bundle.pages[parsed.slug];
      if (!page) {
        window.location.href = href;
        return;
      }
      const targetUrl = "/docs/" + parsed.slug + parsed.hash;
      if (push) history.pushState({ slug: parsed.slug }, "", targetUrl);
      applyPage(page, { hash: parsed.hash, preserveScroll: false });
    });
  }

  window.addEventListener("popstate", () => {
    const cleanPath = window.location.pathname.replace(/\\/+$/, "") || "/";
    if (cleanPath === "/") {
      if (activeView !== "reader") {
        void activateReader(window.location.pathname + window.location.search + window.location.hash, false);
      }
      return;
    }
    const parsed = parseDocsUrl(window.location.href);
    if (!parsed) return;
    if (activeView === "reader") {
      restoreDocsView();
    }
    if (parsed.slug === currentSlug) {
      if (parsed.hash) scrollToHash(parsed.hash, false);
      return;
    }
    navigateTo(window.location.href, { push: false });
  });

  // =========================================================================
  // ZERO-THRASH 120FPS SCROLL-SPY + GLIDING VERMILION BRANCH RAIL
  // =========================================================================
  function moveBranchRail(linkEl) {
    if (!spyRail || !linkEl) return;
    const li = linkEl.closest(".branch");
    if (!li) return;
    const top = li.offsetTop + 4;
    const height = Math.max(14, li.offsetHeight - 8);
    if (!spyRail.classList.contains("is-ready")) {
      spyRail.style.transition = "none";
      spyRail.style.transform = "translate3d(0, " + top + "px, 0) scaleY(" + height + ")";
      void spyRail.offsetHeight;
      spyRail.style.transition = "";
      spyRail.classList.add("is-ready");
      return;
    }
    spyRail.style.transform = "translate3d(0, " + top + "px, 0) scaleY(" + height + ")";
  }

  function refreshSpyLayout() {
    for (const s of spySections) {
      s.top = s.el.getBoundingClientRect().top + window.scrollY;
    }
    if (activeSpySection) {
      moveBranchRail(activeSpySection.a);
    }
  }

  function updateSpyNow() {
    spyTicking = false;
    if (!spySections.length) return;
    const y = window.scrollY + 112;
    let current = spySections[0];
    for (let i = 0; i < spySections.length; i++) {
      if (spySections[i].top <= y) current = spySections[i];
      else break;
    }
    if (current !== activeSpySection) {
      if (activeSpySection) activeSpySection.a.classList.remove("is-active");
      current.a.classList.add("is-active");
      activeSpySection = current;
      moveBranchRail(current.a);
    }
  }

  function onScrollSpy() {
    if (activeView !== "docs") return;
    if (!spyTicking) {
      spyTicking = true;
      requestAnimationFrame(updateSpyNow);
    }
  }

  function rebuildSpy() {
    spySections = [];
    activeSpySection = null;
    const activeWrap = sidebarEl
      ? sidebarEl.querySelector('.branch-wrap[data-branch-slug="' + currentSlug + '"]')
      : null;
    spyRail = activeWrap ? activeWrap.querySelector(".branch-rail") : null;
    const links = activeWrap ? Array.from(activeWrap.querySelectorAll(".branch .nav-link")) : [];
    for (const a of links) {
      const href = a.getAttribute("href") || "";
      const hash = href.split("#")[1];
      const el = hash ? document.getElementById(hash) : null;
      if (el) {
        spySections.push({ a, el, top: el.getBoundingClientRect().top + window.scrollY });
      }
    }
    updateSpyNow();
  }

  window.addEventListener("scroll", onScrollSpy, { passive: true });
  window.addEventListener("resize", () => {
    if (activeView === "docs") requestAnimationFrame(refreshSpyLayout);
  }, { passive: true });
  rebuildSpy();

  // =========================================================================
  // INSTANT ⌘K SEARCH (< 2ms keystroke latency, smooth open/close)
  // =========================================================================
  function highlightText(text, terms) {
    let out = escapeHtml(text);
    for (const term of terms) {
      if (!term) continue;
      const safe = term.replace(/[.*+?^$()|[\\]\\\\]/g, "\\\\$&");
      out = out.replace(new RegExp("(" + safe + ")", "gi"), "<mark>$1</mark>");
    }
    return out;
  }

  function snippetFor(text, terms) {
    if (!text) return "";
    const lower = text.toLowerCase();
    let pos = -1;
    for (const t of terms) {
      const idx = lower.indexOf(t);
      if (idx !== -1 && (pos === -1 || idx < pos)) pos = idx;
    }
    const start = pos > 48 ? pos - 40 : 0;
    let slice = text.slice(start, start + 150).trim();
    if (start > 0) slice = "…" + slice;
    if (start + 150 < text.length) slice = slice + "…";
    return highlightText(slice, terms);
  }

  function scoreNormalized(item, terms, raw) {
    let score = 0;
    for (let i = 0; i < terms.length; i++) {
      const t = terms[i];
      let matched = false;
      if (item.p.includes(t)) { score += item.p === t ? 40 : 18; matched = true; }
      if (item.h.includes(t)) { score += item.h === t ? 32 : 14; matched = true; }
      if (item.t.includes(t)) { score += 5; matched = true; }
      if (!matched) return 0;
    }
    if (item.p.includes(raw) || item.h.includes(raw)) score += 12;
    return score;
  }

  function selectIndex(idx) {
    if (!rendered.length) return;
    activeIdx = (idx + rendered.length) % rendered.length;
    const items = list.querySelectorAll(".search-item");
    for (let i = 0; i < items.length; i++) {
      const selected = i === activeIdx;
      items[i].setAttribute("aria-selected", selected ? "true" : "false");
      if (selected) items[i].scrollIntoView({ block: "nearest" });
    }
  }

  function paintResults(data, query) {
    const q = query.trim().toLowerCase();
    if (!q) {
      rendered = data.filter((x) => !x.e.heading && !x.e.hidden).slice(0, 8).map((x) => x.e);
      activeIdx = 0;
      list.innerHTML = rendered
        .map((e, i) => {
          const href = e.path || e.url;
          return (
            '<li class="search-item" role="option" aria-selected="' +
            (i === 0 ? "true" : "false") +
            '"><a href="' +
            escapeHtml(href) +
            '"><div class="search-item-body"><div class="search-item-title">' +
            (e.section ? '<span class="search-item-section">' + escapeHtml(e.section) + " /</span> " : "") +
            escapeHtml(e.page) +
            '</div><div class="search-item-snippet">' +
            escapeHtml((e.text || "").slice(0, 120)) +
            '</div></div><span class="search-enter" aria-hidden="true">↵</span></a></li>'
          );
        })
        .join("");
      return;
    }

    const terms = q.split(/\\s+/).filter(Boolean);
    const scored = [];
    for (let i = 0; i < data.length; i++) {
      const score = scoreNormalized(data[i], terms, q);
      if (score > 0) scored.push({ entry: data[i].e, score });
    }
    scored.sort((a, b) => b.score - a.score);
    rendered = scored.slice(0, 14).map((x) => x.entry);

    if (!rendered.length) {
      list.innerHTML = '<li class="search-empty">No matching sections for "' + escapeHtml(query.trim()) + '".</li>';
      return;
    }

    activeIdx = 0;
    list.innerHTML = rendered
      .map((e, i) => {
        const href = e.path || e.url;
        const titleHtml = e.heading
          ? '<span class="search-item-section">' + escapeHtml(e.page) + " /</span> " + highlightText(e.heading, terms)
          : highlightText(e.page, terms);
        return (
          '<li class="search-item" role="option" aria-selected="' +
          (i === 0 ? "true" : "false") +
          '"><a href="' +
          escapeHtml(href) +
          '"><div class="search-item-body"><div class="search-item-title">' +
          titleHtml +
          '</div><div class="search-item-snippet">' +
          snippetFor(e.text, terms) +
          '</div></div><span class="search-enter" aria-hidden="true">↵</span></a></li>'
        );
      })
      .join("");
  }

  function renderResults(query) {
    if (searchEntries) {
      paintResults(searchEntries, query);
      return;
    }
    loadIndex().then((data) => {
      if (input) paintResults(data, input.value);
    });
  }

  function openSearch() {
    if (!dialog) return;
    if (closingTimer) {
      clearTimeout(closingTimer);
      closingTimer = null;
    }
    dialog.removeAttribute("data-closing");
    if (mobileMenu && mobileMenu.classList.contains("is-open")) {
      mobileMenu.classList.remove("is-open");
      if (menuBtn) menuBtn.setAttribute("aria-expanded", "false");
      document.body.style.overflow = "";
    }
    if (!dialog.open) dialog.showModal();
    input.focus();
    input.select();
    renderResults(input.value);
  }

  function closeSearch(immediate) {
    if (!dialog || !dialog.open) return;
    if (closingTimer) {
      clearTimeout(closingTimer);
      closingTimer = null;
    }
    if (immediate || prefersReducedMotion()) {
      dialog.removeAttribute("data-closing");
      dialog.close();
      return;
    }
    dialog.setAttribute("data-closing", "true");
    closingTimer = setTimeout(() => {
      closingTimer = null;
      dialog.removeAttribute("data-closing");
      if (dialog.open) dialog.close();
    }, 90);
  }

  triggers.forEach((btn) => btn.addEventListener("click", openSearch));
  if (closeBtn) closeBtn.addEventListener("click", () => closeSearch(false));
  if (dialog) {
    dialog.addEventListener("click", (e) => {
      if (e.target === dialog) closeSearch(false);
    });
    dialog.addEventListener("cancel", (e) => {
      if (!prefersReducedMotion()) {
        e.preventDefault();
        closeSearch(false);
      }
    });
  }
  if (input) {
    input.addEventListener("input", () => renderResults(input.value));
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        selectIndex(activeIdx + 1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        selectIndex(activeIdx - 1);
      } else if (e.key === "Enter" && rendered[activeIdx]) {
        e.preventDefault();
        const target = rendered[activeIdx].path || rendered[activeIdx].url;
        closeSearch(true);
        navigateTo(target);
      }
    });
  }

  document.addEventListener("keydown", (e) => {
    if (activeView !== "docs") return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (dialog && dialog.open) closeSearch(false);
      else openSearch();
    } else if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const tag = document.activeElement && document.activeElement.tagName;
      if (tag !== "INPUT" && tag !== "TEXTAREA") {
        e.preventDefault();
        openSearch();
      }
    }
  });

  // Registered before Reader mounts so hidden Reader shortcuts never fire after navigating Back to /docs
  window.addEventListener("keydown", (e) => {
    if (activeView === "docs") {
      e.stopImmediatePropagation();
    }
  });

  // Mobile navigation sheet
  if (menuBtn && mobileMenu) {
    menuBtn.addEventListener("click", () => {
      const open = mobileMenu.classList.toggle("is-open");
      menuBtn.setAttribute("aria-expanded", open ? "true" : "false");
      document.body.style.overflow = open ? "hidden" : "";
    });
  }

  // =========================================================================
  // DELEGATED CLICK HANDLER (Copy code, heading anchors, instant doc links)
  // =========================================================================
  document.addEventListener("click", (e) => {
    const target = e.target;
    if (!(target instanceof Element)) return;

    if (activeView === "reader") {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const anchor = target.closest("a[href]");
      if (!anchor || anchor.hasAttribute("download") || (anchor.target && anchor.target !== "_self")) return;
      const href = anchor.getAttribute("href");
      if (!href || href.startsWith("#")) return;
      const parsedDocs = parseDocsUrl(href);
      if (parsedDocs) {
        e.preventDefault();
        restoreDocsView();
        navigateTo(href);
      }
      return;
    }

    // 1. Copy code button
    const copyBtn = target.closest(".copy-code");
    if (copyBtn) {
      const pre = copyBtn.parentElement && copyBtn.parentElement.querySelector("pre");
      if (!pre) return;
      if (navigator.clipboard) {
        navigator.clipboard
          .writeText(pre.innerText.replace(/\\n$/, ""))
          .then(() => {
            copyBtn.setAttribute("data-copied", "true");
            clearTimeout(copyBtn._copyTimer);
            copyBtn._copyTimer = setTimeout(() => copyBtn.removeAttribute("data-copied"), 1500);
          })
          .catch(() => {});
      }
      return;
    }

    // 2. Heading anchor copy + accent pulse
    const headingLink = target.closest(".heading-link");
    if (headingLink) {
      const href = headingLink.getAttribute("href");
      if (href) {
        const fullUrl = new URL(href, window.location.href).toString();
        if (navigator.clipboard) navigator.clipboard.writeText(fullUrl).catch(() => {});
        flashHeading(headingLink.parentElement);
      }
      return;
    }

    // 3. Instant soft navigation for internal /docs/* links
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const anchor = target.closest("a[href]");
    if (!anchor) return;
    if (anchor.hasAttribute("download") || (anchor.target && anchor.target !== "_self")) return;
    const href = anchor.getAttribute("href");
    if (!href || href.startsWith("#")) return;

    const parsed = parseDocsUrl(href);
    if (!parsed) {
      let targetUrl = null;
      try {
        targetUrl = new URL(href, window.location.href);
      } catch {
        targetUrl = null;
      }
      if (targetUrl && targetUrl.origin === window.location.origin && (targetUrl.pathname === "/" || targetUrl.pathname === "")) {
        e.preventDefault();
        if (mobileMenu && mobileMenu.classList.contains("is-open")) {
          mobileMenu.classList.remove("is-open");
          if (menuBtn) menuBtn.setAttribute("aria-expanded", "false");
          document.body.style.overflow = "";
        }
        if (dialog && dialog.open) closeSearch(true);
        void activateReader(targetUrl.pathname + targetUrl.search + targetUrl.hash, true);
        return;
      }
      if (mobileMenu && mobileMenu.contains(anchor)) {
        mobileMenu.classList.remove("is-open");
        if (menuBtn) menuBtn.setAttribute("aria-expanded", "false");
        document.body.style.overflow = "";
      }
      return;
    }

    e.preventDefault();
    if (dialog && dialog.open && dialog.contains(anchor)) {
      closeSearch(true);
    }
    navigateTo(href);
  });

  // =========================================================================
  // INSTANT DOCS -> READER HANDOFF (< 50ms click to final pixel render)
  // =========================================================================
  const READER_TITLE = "Interleaf (.leaf) | Plain-Text Bible Study Format & Reader";
  const docsShellNodes = Array.from(document.body.children).filter((el) => el.tagName !== "SCRIPT");
  let readerWarmPromise = null;
  let readerCssLink = null;
  let readerHost = null;
  let savedDocsScrollY = 0;

  function readSavedReaderTheme() {
    try {
      const raw = window.localStorage.getItem("interleaf.workspace.v1");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.theme === "ink") return "ink";
      }
    } catch {
      // Ignore restricted storage
    }
    return "paper";
  }

  function ensureReaderFontPreload() {
    if (!document.head.querySelector('link[href="/fonts/Newsreader-Variable.woff2"]')) {
      const fontLink = document.createElement("link");
      fontLink.rel = "preload";
      fontLink.as = "font";
      fontLink.type = "font/woff2";
      fontLink.crossOrigin = "";
      fontLink.href = "/fonts/Newsreader-Variable.woff2";
      document.head.appendChild(fontLink);
    }
    if (document.fonts && typeof document.fonts.load === "function") {
      document.fonts.load('400 18px "Newsreader"').catch(() => {});
    }
  }

  const CONCEALED_HOST_CSS =
    "position:fixed;inset:0;visibility:hidden;pointer-events:none;z-index:-1;overflow:hidden;contain:layout style paint;";

  function ensureReaderHost(concealed) {
    if (!readerHost) {
      readerHost = document.createElement("div");
      readerHost.id = "app";
      if (concealed) {
        readerHost.style.cssText = CONCEALED_HOST_CSS;
        readerHost.inert = true;
      }
      document.body.appendChild(readerHost);
    }
    return readerHost;
  }

  function warmReader() {
    if (readerWarmPromise) return readerWarmPromise;
    ensureReaderFontPreload();
    readerWarmPromise = fetch("/", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.text() : ""))
      .then((html) => {
        if (!html) return null;
        const cssMatch = /<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/i.exec(html) ||
          /<link[^>]+href="([^"]+\\.css[^"]*)"[^>]+rel="stylesheet"/i.exec(html);
        if (cssMatch && !readerCssLink) {
          const link = document.createElement("link");
          link.rel = "stylesheet";
          link.href = cssMatch[1];
          link.media = "not all";
          link.setAttribute("data-il-reader-css", "true");
          document.head.appendChild(link);
          readerCssLink = link;
        }
        const wasmMatch = /<link[^>]+href="(\\/interleaf_wasm\\.wasm[^"]*)"/i.exec(html);
        if (wasmMatch && !document.head.querySelector('link[data-il-wasm-preload]')) {
          const wl = document.createElement("link");
          wl.rel = "preload";
          wl.as = "fetch";
          wl.crossOrigin = "";
          wl.href = wasmMatch[1];
          wl.setAttribute("data-il-wasm-preload", "true");
          document.head.appendChild(wl);
        }
        const jsMatch = /<script[^>]+type="module"[^>]+src="([^"]+)"/i.exec(html) ||
          /<script[^>]+src="([^"]+)"[^>]+type="module"/i.exec(html);
        if (!jsMatch) return null;
        window.__INTERLEAF_DOCS_SHELL__ = true;
        return import(/* @vite-ignore */ jsMatch[1]).then(() => {
          const api = window.__INTERLEAF_READER_HANDOFF__;
          if (!api) return null;
          return api.ready.then(() => {
            // Pre-mount Reader into a concealed layer (matching /landing) so clicking
            // "Open Reader" is a single-frame visibility swap (< 50ms to final pixel).
            const host = ensureReaderHost(activeView !== "reader");
            return api.mount(host).then(() => api);
          });
        });
      })
      .catch(() => null);
    return readerWarmPromise;
  }

  function restoreDocsView() {
    activeView = "docs";
    document.documentElement.dataset.ilActiveView = "docs";
    document.documentElement.classList.remove("theme-ink");
    if (readerHost) {
      readerHost.style.cssText = CONCEALED_HOST_CSS;
      readerHost.inert = true;
    }
    if (readerCssLink) readerCssLink.media = "not all";
    const docsCss = document.getElementById("docs-inline-css");
    if (docsCss) docsCss.disabled = false;
    for (const el of docsShellNodes) {
      el.hidden = false;
      el.inert = false;
    }
    if (lastDocsTitle) document.title = lastDocsTitle;
    window.scrollTo({ top: savedDocsScrollY, behavior: "instant" });
  }

  async function activateReader(targetUrl, pushHistory) {
    if (activeView === "reader") return;
    savedDocsScrollY = window.scrollY;
    lastDocsTitle = document.title;
    activeView = "reader";

    if (pushHistory) {
      try {
        history.pushState({ view: "reader", fromDocs: true }, "", targetUrl || "/");
      } catch {
        // Ignore history restrictions
      }
    }

    const warmP = warmReader();

    // Swap stylesheets and theme synchronously to prevent any FOUC
    const savedTheme = readSavedReaderTheme();
    document.documentElement.classList.toggle("theme-ink", savedTheme === "ink");
    if (readerCssLink) readerCssLink.media = "all";
    const docsCss = document.getElementById("docs-inline-css");
    if (docsCss) docsCss.disabled = true;

    for (const el of docsShellNodes) {
      el.hidden = true;
      el.inert = true;
    }

    const host = ensureReaderHost(false);
    host.style.cssText = "";
    host.hidden = false;
    host.inert = false;
    document.title = READER_TITLE;
    window.scrollTo({ top: 0, behavior: "instant" });

    document.documentElement.dataset.ilActiveView = "reader";
    document.dispatchEvent(new CustomEvent("interleaf:reader-activated", { bubbles: true }));

    const immediateApi = window.__INTERLEAF_READER_HANDOFF__;
    if (immediateApi && immediateApi.isReady()) {
      await immediateApi.mount(host);
      return;
    }

    const api = await warmP;
    if (activeView !== "reader") return;
    if (readerCssLink) readerCssLink.media = "all";
    if (!api) {
      window.location.href = targetUrl || "/";
      return;
    }
    await api.mount(host);
  }

  document.querySelectorAll('a[href="/"]').forEach((a) => {
    a.addEventListener("pointerenter", warmReader, { once: true, passive: true });
    a.addEventListener("touchstart", warmReader, { once: true, passive: true });
    a.addEventListener("focus", warmReader, { once: true });
  });
  // Warm immediately after first paint so Docs -> Reader is ready before the user clicks
  requestAnimationFrame(() => setTimeout(warmReader, 0));
})();
`;
