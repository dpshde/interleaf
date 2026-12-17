// Shared CSS & lightweight client enhancement JS for Interleaf Docs.
// Visual grammar: Rex Docs layout, typography scale, edge-gradient surfaces,
// tree-branch sidebar sub-TOC, and native <dialog> ⌘K search — rendered in
// Interleaf's Paper (#fdfcfa) and Ink (#181716) semantic tokens.

export const DOCS_CSS = `/* Interleaf Docs — Uncut Washi Sheet brand & Paper/Ink semantic tokens */
:root {
  color-scheme: light dark;
  --font-display: "Puritan", "Source Sans 3", -apple-system, BlinkMacSystemFont, sans-serif;
  --font-sans: "Source Sans 3", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Helvetica, Arial, sans-serif;
  --font-serif: "Newsreader", Georgia, "Times New Roman", serif;
  --font-mono: "JetBrains Mono", ui-monospace, "SF Mono", Menlo, Monaco, Consolas, monospace;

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
  --color-paper: #faf8f1;
  --color-paper-soft: #f2ede2;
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
  --syn-comment: #787167;
  --syn-date: #a8a094;
  --syn-fn: #f07867;
  --syn-flag: #7db4f0;
  --syn-ai: #c2a0f2;
  --syn-ok: #6cd09a;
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
  background: color-mix(in srgb, var(--color-paper) 82%, transparent);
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
  transition: opacity 0.12s;
}

.brand-link:hover {
  opacity: 0.82;
}

.brand-mark {
  width: 1.5rem;
  height: 1.5rem;
  border-radius: 4px;
  background: #c33d29;
  display: grid;
  place-items: center;
  color: #f8f6e7;
  flex-shrink: 0;
}

.brand-mark svg {
  width: 1.15rem;
  height: 1.15rem;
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
  transition: color 0.12s;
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
  transition: background-color 0.12s, border-color 0.12s;
}

.docs-links a.nav-cta:hover {
  background: var(--color-accent-deep);
  border-color: var(--color-accent-deep);
  color: #f8f6e7;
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
}

.menu-toggle:hover {
  background: var(--color-wash);
}

.menu-toggle path {
  transition: transform 0.18s ease, opacity 0.18s ease;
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
    contain: layout;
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
  transition: border-color 0.12s, color 0.12s, background-color 0.12s;
}

.search-trigger:hover {
  border-color: var(--color-faint);
  color: var(--color-ink);
  background: var(--color-paper-soft);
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
}

.search-trigger kbd {
  margin-left: auto;
  font-family: var(--font-mono);
  font-size: 0.72rem;
  color: var(--color-muted);
}

/* Sidebar navigation groups + tree-branch active page TOC */
.sidebar-nav {
  display: flex;
  flex-direction: column;
  gap: 1.65rem;
  padding-top: 1.65rem;
  font-size: var(--text-nav);
  line-height: var(--text-nav-lh);
  letter-spacing: var(--text-nav-ls);
}

.nav-group h2 {
  font-size: inherit;
  font-weight: 400;
  color: var(--color-muted);
  padding-bottom: 0.6rem;
}

.nav-group ul {
  list-style: none;
}

.nav-link {
  display: block;
  padding-block: 0.27rem;
  color: var(--color-soft);
  transition: color 0.1s;
}

.nav-link:hover,
.nav-link[aria-current="page"] {
  color: var(--color-ink);
}

.nav-link[aria-current="page"] {
  font-weight: 500;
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
   MOBILE MENU SHEET
   ========================================================================= */
.mobile-menu {
  position: fixed;
  inset: var(--nav-height) 0 0 0;
  z-index: 80;
  background: var(--color-paper);
  overflow-y: auto;
  padding: 1.25rem 1.5rem 3.5rem;
  display: none;
}

.mobile-menu.is-open {
  display: block;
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
}

.mobile-menu .mobile-top-links a:hover {
  color: var(--color-ink);
}

/* =========================================================================
   ARTICLE CONTENT (Exact Rex proportions, subtle borders, wide tables)
   ========================================================================= */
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
  color: var(--color-ink);
  text-decoration: underline;
  text-decoration-color: var(--color-faint);
  text-underline-offset: 0.2em;
  transition: text-decoration-color 0.1s;
}

.article a:hover {
  text-decoration-color: currentColor;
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
  transition: opacity 0.1s, color 0.1s;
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
}

@media (hover: none) {
  .article .heading-link {
    color: var(--color-faint);
    opacity: 1;
  }
}

.article .heading-flash {
  color: var(--color-accent);
  transition: color 0.45s ease;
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
  transition: color 0.12s, background-color 0.12s, border-color 0.12s;
}

.article .copy-code:hover {
  color: var(--code-ink);
  background: rgba(242, 237, 226, 0.14);
  border-color: rgba(242, 237, 226, 0.3);
}

.article .copy-code:focus-visible {
  outline: none;
  border-color: var(--code-ink);
  box-shadow: inset 0 0 0 1px var(--code-ink);
  color: var(--code-ink);
}

.article .copy-code svg {
  width: 0.95rem;
  height: 0.95rem;
}

.article .copy-code .copy-done,
.article .copy-code[data-copied] .copy-idle {
  display: none;
}

.article .copy-code[data-copied] .copy-done {
  display: inline;
  color: var(--syn-ok);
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

/* Tables */
.article .table-panel {
  margin-bottom: 1.4rem;
  overflow-x: auto;
}

@media (min-width: 74rem) {
  .article .table-panel {
    width: max-content;
    min-width: 100%;
    max-width: min(100% + 8rem, 50vw + var(--measure) / 2 - 3.5rem);
  }
}

.article table {
  border-collapse: collapse;
  width: 100%;
  font-size: var(--text-nav);
  line-height: 1.48;
}

.article :where(th, td) {
  vertical-align: top;
  padding: 0.52rem 0.875rem;
  text-align: left;
}

.article th {
  font-weight: 600;
  font-size: 0.78rem;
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

.article td:first-child code {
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
  transition: background-color 0.1s;
}

.pager-link:hover {
  background: var(--color-wash);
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
  transition: color 0.1s;
}

.doc-footer a:hover {
  color: var(--color-ink);
}

/* =========================================================================
   SEARCH DIALOG (Native <dialog>, crisp paper geometry)
   ========================================================================= */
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
}

dialog.search-dialog::backdrop {
  background: rgba(24, 23, 22, 0.22);
  -webkit-backdrop-filter: blur(2px);
  backdrop-filter: blur(2px);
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
  border-radius: 0.4rem;
  transition: color 0.1s, background-color 0.1s;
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
  transition: background-color 0.08s;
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
  flex-shrink: 0;
  padding-top: 0.1rem;
}

.search-item[aria-selected="true"] .search-enter {
  opacity: 1;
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

.docs-links a.nav-cta:focus-visible {
  outline: none;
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

  let indexPromise = null;
  let activeIdx = 0;
  let rendered = [];

  function loadIndex() {
    if (!indexPromise) {
      indexPromise = fetch("/docs/search.json")
        .then((r) => (r.ok ? r.json() : []))
        .catch(() => []);
    }
    return indexPromise;
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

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

  function scoreEntry(entry, terms, raw) {
    const page = (entry.page || "").toLowerCase();
    const heading = (entry.heading || "").toLowerCase();
    const text = (entry.text || "").toLowerCase();
    let score = 0;
    for (const t of terms) {
      let matched = false;
      if (page.includes(t)) { score += page === t ? 40 : 18; matched = true; }
      if (heading.includes(t)) { score += heading === t ? 32 : 14; matched = true; }
      if (text.includes(t)) { score += 5; matched = true; }
      if (!matched) return 0;
    }
    if (page.includes(raw) || heading.includes(raw)) score += 12;
    return score;
  }

  function selectIndex(idx) {
    if (!rendered.length) return;
    activeIdx = (idx + rendered.length) % rendered.length;
    const items = list.querySelectorAll(".search-item");
    items.forEach((el, i) => {
      el.setAttribute("aria-selected", i === activeIdx ? "true" : "false");
      if (i === activeIdx) el.scrollIntoView({ block: "nearest" });
    });
  }

  async function renderResults(query) {
    const q = query.trim().toLowerCase();
    const data = await loadIndex();
    if (!q) {
      rendered = data.filter((e) => !e.heading).slice(0, 8);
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
    rendered = data
      .map((entry) => ({ entry, score: scoreEntry(entry, terms, q) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 14)
      .map((x) => x.entry);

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

  function openSearch() {
    if (!dialog) return;
    if (mobileMenu && mobileMenu.classList.contains("is-open")) {
      mobileMenu.classList.remove("is-open");
      if (menuBtn) menuBtn.setAttribute("aria-expanded", "false");
    }
    if (!dialog.open) dialog.showModal();
    input.focus();
    input.select();
    renderResults(input.value);
  }

  function closeSearch() {
    if (dialog && dialog.open) dialog.close();
  }

  triggers.forEach((btn) => btn.addEventListener("click", openSearch));
  if (closeBtn) closeBtn.addEventListener("click", closeSearch);
  if (dialog) {
    dialog.addEventListener("click", (e) => {
      if (e.target === dialog) closeSearch();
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
        closeSearch();
        window.location.href = target;
      }
    });
  }

  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (dialog && dialog.open) closeSearch();
      else openSearch();
    } else if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const tag = document.activeElement && document.activeElement.tagName;
      if (tag !== "INPUT" && tag !== "TEXTAREA") {
        e.preventDefault();
        openSearch();
      }
    }
  });

  // Mobile navigation sheet
  if (menuBtn && mobileMenu) {
    menuBtn.addEventListener("click", () => {
      const open = mobileMenu.classList.toggle("is-open");
      menuBtn.setAttribute("aria-expanded", open ? "true" : "false");
      document.body.style.overflow = open ? "hidden" : "";
    });
    mobileMenu.querySelectorAll("a").forEach((a) => {
      a.addEventListener("click", () => {
        mobileMenu.classList.remove("is-open");
        menuBtn.setAttribute("aria-expanded", "false");
        document.body.style.overflow = "";
      });
    });
  }

  // Copy code buttons
  document.querySelectorAll(".copy-code").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const pre = btn.parentElement && btn.parentElement.querySelector("pre");
      if (!pre) return;
      try {
        await navigator.clipboard.writeText(pre.innerText.replace(/\\n$/, ""));
        btn.setAttribute("data-copied", "true");
        setTimeout(() => btn.removeAttribute("data-copied"), 1500);
      } catch {
        // Clipboard unavailable
      }
    });
  });

  // Heading anchor copy + accent pulse
  document.querySelectorAll(".heading-link").forEach((link) => {
    link.addEventListener("click", () => {
      const heading = link.parentElement;
      const fullUrl = new URL(link.getAttribute("href"), window.location.href).toString();
      if (navigator.clipboard) navigator.clipboard.writeText(fullUrl).catch(() => {});
      if (heading) {
        heading.classList.add("heading-flash");
        setTimeout(() => heading.classList.remove("heading-flash"), 500);
      }
    });
  });

  // Scroll-spy for sidebar tree-branch sub-TOC
  const branchLinks = Array.from(document.querySelectorAll(".sidebar .branch .nav-link"));
  if (branchLinks.length) {
    const sections = branchLinks
      .map((a) => {
        const hash = a.getAttribute("href").split("#")[1];
        const el = hash ? document.getElementById(hash) : null;
        return el ? { a, el } : null;
      })
      .filter(Boolean);

    const updateSpy = () => {
      const y = window.scrollY + 110;
      let current = sections[0];
      for (const s of sections) {
        if (s.el.offsetTop <= y) current = s;
      }
      sections.forEach((s) => s.a.classList.toggle("is-active", s === current));
    };

    window.addEventListener("scroll", updateSpy, { passive: true });
    updateSpy();
  }

  // Warm the Reader HTML + entry JS/CSS into browser cache on hover/touch for instant Docs -> Reader handoff
  let readerWarmed = false;
  const warmReader = () => {
    if (readerWarmed) return;
    readerWarmed = true;
    fetch("/", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.text() : ""))
      .then((html) => {
        if (!html) return;
        const urls = new Set();
        for (const m of html.matchAll(/(?:src|href)="(\\/assets\\/[^"]+)"/g)) urls.add(m[1]);
        urls.forEach((u) => {
          const link = document.createElement("link");
          link.rel = u.endsWith(".js") ? "modulepreload" : "preload";
          if (u.endsWith(".css")) link.as = "style";
          link.href = u;
          document.head.appendChild(link);
        });
      })
      .catch(() => {});
  };
  document.querySelectorAll('a[href="/"]').forEach((a) => {
    a.addEventListener("pointerenter", warmReader, { once: true, passive: true });
    a.addEventListener("touchstart", warmReader, { once: true, passive: true });
    a.addEventListener("focus", warmReader, { once: true });
  });
  if (document.readyState === "complete") {
    setTimeout(warmReader, 150);
  } else {
    window.addEventListener("load", () => setTimeout(warmReader, 150), { once: true });
  }
})();
`;
