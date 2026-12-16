# Interleaf Design System (`DESIGN.md`)

Binding visual and interaction specification for Interleaf across all web surfaces: Reader & `⌘K` Omnibox (`src/styles.css`), Graph View (`src/extensions/graph-view.css`), and Docs (`scripts/docs-assets.mjs`). Every UI or CSS change MUST follow this file.

Source of truth for runtime CSS tokens: [`src/styles.css`](./src/styles.css). Brand identity and voice: [`brand/INDEX.md`](./brand/INDEX.md).

---

## 1. Overview & Aesthetic Posture

Interleaf is modeled on **interleaved historic Bibles**—printed Scripture interleaved with quiet blank pages for lifelong study.

- **Scripture is the page; UI is whisper-quiet.** Chrome recedes into warm Paper/Ink margins. Reading flow is protected above all else.
- **Calm editorial restraint over SaaS chrome.** Avoid dashboard card walls, heavy drop shadows, neon gradients, loud badge piles, or decorative emojis.
- **Strict human–AI boundary.** Human study artifacts and AI-authored `proposed` artifacts are always visually distinct. Never blur provenance.
- **Zero-layout-shift interactivity.** Hovering, focusing, or arrowing across controls must never jump, widen, or reflow neighboring elements.

---

## 2. Color System

All colors live as CSS custom properties in `.theme-paper` (light) and `.theme-ink` (dark) inside `src/styles.css`. **Never hardcode raw `#hex` or `rgba(...)` values inside component rules.**

### Surfaces & Ink

| Token | Paper (Light) | Ink (Dark) | Role |
|---|---|---|---|
| `--bg` | `#fdfcfa` | `#181716` | Primary page & modal canvas; text on solid accent fills |
| `--subtle` | `#f5f3ee` | `#211f1d` | Secondary surfaces, token bars, quiet pills, code blocks |
| `--hover` | `#efece5` | `#292624` | Hover tint on quiet controls |
| `--border` | `#e8e3d9` | `#2f2c28` | Standard 1px hairline dividers and borders |
| `--border-strong` | `#d4cdc0` | `#46413b` | Emphasized borders, modals, inputs, hover borders |
| `--ink` | `#221f1c` | `#ece9e3` | Primary reading and UI ink |
| `--ink-soft` | `#6c665d` | `#9e978d` | Secondary labels, subtitles, metadata |
| `--ink-faint` | `#a49d92` | `#6c665e` | Micro-labels, keyboard hints, placeholders |

### Semantic Accents

Every solid semantic fill uses `color: var(--bg)` (never hardcoded `#ffffff` or `#000000`), guaranteeing WCAG AA+ contrast in both Paper and Ink:

| Token | Paper | Ink | Contrast vs `--bg` | Strict Semantic Role |
|---|---|---|---|---|
| `--accent` / `--accent-soft` | `#b8423e` | `#e06c68` | 5.2:1 / 6.4:1 | Primary human focus, active selection, `@` anchors, `#tags`, active CTA |
| `--ai` / `--ai-soft` | `#774ab2` | `#c2a0f2` | 6.1:1 / 8.3:1 | AI-authored / `proposed` provenance **only**. Never use for human actions |
| `--ok` / `--ok-soft` | `#237449` | `#6cd09a` | 5.6:1 / 10.6:1 | Human-`verified` state, read indicators, passing checks |
| `--guide` / `--guide-soft` | `#8c5c19` | `#e2b868` | 5.4:1 / 10.1:1 | Calm syntax guidance, query helpers, Strong's chips (never red alarms) |

### Paper Highlights & Syntax
- **Highlights (`--hl-gold`, `--hl-blue`, `--hl-green`, `--hl-pink`, `--hl-purple`, `--hl-orange`):** Translucent colored-pencil/highlighter washes rendered inline with `box-decoration-break: clone`, never opaque pills.
- **Syntax (`--syn-*`):** Calibrated Paper/Ink tokens for `.leaf` keywords, headers, anchors, refs, Strong's codes, strings, operators, tags, comments, and dates.

---

## 3. Typography

Three purposeful families, each with one job:

| Role | Token | Family | Usage |
|---|---|---|---|
| Reading text | `--font-serif` | `Newsreader` (optional `Literata`) | Scripture prose, passage jump chips, verse previews, editorial titles |
| UI chrome | `--font-ui` | `Plus Jakarta Sans` | Buttons, navigation, labels, microcopy, guidance |
| Code & refs | `--font-mono` | `IBM Plex Mono` | `.leaf` source, BCV refs, Strong's codes, query tokens, keyboard hints |

### Rules
- **Measure:** Keep Scripture and docs prose within comfortable book measure (`660px` reader column; `clamp(38rem, …, 46rem)` docs).
- **Tabular numerals:** Apply `font-variant-numeric: tabular-nums` to chapter grids, match counts, line numbers, and date stamps.
- **Weight stability:** Never switch `font-weight` between inactive and active states on inline horizontal chips/tabs if doing so shifts neighbor widths.

---

## 4. Layout & Spatial Rhythm

- **Base rhythm:** 4px / 6px / 8px / 10px / 12px / 14px / 16px / 24px spacing cadence.
- **Layer 0 (Book):** Sticky 3-control header (`passage`, `⌘K`, `Aa`, `script`), generous vertical reading rhythm, wide-margin Tufte sidenotes on desktop (`>= 1120px`), compact inline margin indicators below.
- **Mobile (`<= 760px`):**
  - Modals (Omnibox, Script Drawer) expand cleanly to `100dvh` full-screen sheets with `env(safe-area-inset-top)` and `env(safe-area-inset-bottom)`.
  - Selection Dock snaps flush to the bottom edge as a rounded top sheet.
  - All inputs on mobile use `font-size >= 16px` to prevent iOS Safari auto-zoom.
  - Touch targets meet at least `32px–38px` compact chips and `44px–48px` primary rows.

---

## 5. Elevation, Depth & Layering

Shadows use warm ink (`rgba(28, 24, 20, …)`) in Paper and deep black (`rgba(0, 0, 0, …)`) in Ink—never harsh cold shadows on warm paper.

| Token | Role |
|---|---|
| `--shadow-sm` | Active segmented-control pill, subtle floating button group |
| `--shadow-md` | Floating popovers, autocomplete menus, Selection Dock |
| `--shadow-lg` | `⌘K` Omnibox modal |
| `--shadow-drawer` | Side Script Drawer (`-8px 0 32px`) |
| `--scrim` | Modal backdrop tint paired with `backdrop-filter: blur(4px)` |

### Z-Index Ladder
Never invent arbitrary z-index values. Use the semantic ladder:
- `--z-nav: 35` — sticky reader header
- `--z-dock: 40` — floating selection dock & graph toast
- `--z-popover: 45` — chapter/display popovers (backdrop `44`)
- `--z-ac: 50` — inline autocomplete popovers
- `--z-drawer: 55` — script drawer
- `--z-modal: 60` — `⌘K` omnibox modal

---

## 6. Shapes & Radii

Use the 5-token radius scale—no ad-hoc `3px`/`5px`/`7px`/`9px` drift on new components:

| Token | Value | Usage |
|---|---|---|
| `--radius-xs` | `4px` | Badges, `ESC`/`⌘K` keycaps, inline highlights, code tags |
| `--radius-sm` | `6px` | Chips, suggestion pills, selects, compact buttons, inputs |
| `--radius-md` | `10px` | CTA cards, popovers, dropdowns, floating dock, panels |
| `--radius-lg` | `12px` | `⌘K` omnibox modal and dialog surfaces |
| `--radius-pill` | `999px` | Circular color swatches, provenance pills |

---

## 7. Motion, Focus & Accessibility

- **Timing tokens:** `--dur-fast: 110ms`, `--dur-base: 160ms`, `--ease: cubic-bezier(0.2, 0, 0, 1)`.
- **Reduced motion:** Every stylesheet MUST include `@media (prefers-reduced-motion: reduce)` disabling transitions and animations.
- **Native color scheme:** `.theme-paper` declares `color-scheme: light`; `.theme-ink` declares `color-scheme: dark` so native scrollbars and `<select>` menus match the active theme.
- **Keyboard focus:** Every interactive element (`button`, `a`, `select`, `[role="button"]`) MUST show a crisp `:focus-visible` indicator (`2px solid var(--accent)`, `outline-offset: 2px`). Never write `outline: none` unless the element provides an explicit `:focus` / `:focus-visible` border or ring.
- **Text selection:** Use warm vermilion `--sel-tint` for `::selection`.
- **Icons:** Clean minimal inline SVGs only (`fill="currentColor"` / `stroke="currentColor"`). Never decorative emojis.

---

## 8. Components & Anti-Slop Guardrails

### Omnibox (`⌘K`)
- **Separate by condition:** Empty open shows a compact above-the-fold launcher (Quick Actions 2×2 grid, serif Passage jump chips, Topics & Strong's). Active search promotes **at most one** decisive top-hit CTA above the dense flat results list.
- **Calm active selection:** Resting Quick Action and Hero CTA cards sit on calm Paper/Ink surfaces (`--subtle` / `--bg`). The currently active card uses a soft tinted wash (`--accent-soft` or `--ai-soft`) with a tinted border and primary `--ink` text—never a loud full-saturation inverted block.
- **Unified query bar:** Committed tokens (`[verses ▾]`, inline enum `<select>` chips, `group:`), inline completions, and rule-pin swatches live in **one** `.token-bar` strip—never stacked double-bordered bars.
- **Zero-shift suggestions:** Completion pills keep invariant width and weight; the active completion's description and `← → · Tab ⇥` hint render in a fixed-height `18px` line below (`.tok-ac-detail`).
- **Enum controls:** Render query targets, `group by`, and known enum `where` clauses as real inline `<select>` controls with `+ New …` / `+ Custom …` entry on open enums.

### Do's and Don'ts
- **Do** preserve calm whitespace around Scripture; let paper, typography, and subtle borders do the work.
- **Do** reuse `.theme-paper` / `.theme-ink` tokens across Reader, Graph View, and Docs.
- **Do** verify WCAG AA contrast in **both** Paper and Ink whenever inverting text on an accent fill.
- **Don't** flood multiple sibling cards with solid accent backgrounds at the same time.
- **Don't** use `--ai` violet on non-AI actions, queries, or chrome.
- **Don't** hardcode `#ffffff`, `#000000`, or raw `rgba(...)` shadows outside the token block.
- **Don't** ship controls that shift sibling widths or wrap rows when selection changes.
- **Don't** nest `<button>` inside `<button>` (use `div[role="button"]` on container rows that hold inline action buttons like `Verify`).
- **Don't** combine an accent `border-left` stripe with `border-radius` on cards or boxes—use a uniform 1px border (or a square/unrounded rule on margin callouts only).
