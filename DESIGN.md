# Interleaf Design System (`DESIGN.md`)

Binding visual, architectural, and interaction specification for Interleaf across all web surfaces: **Landing** (`src/landing/landing.css`), **Reader & `⌘K` Omnibox** (`src/styles.css`), **Graph View** (`src/extensions/graph-view.css`), and **Docs** (`scripts/docs-assets.mjs`). Every UI or CSS change MUST follow this file.

- Flagship brand & landing tokens: [`src/landing/landing.css`](./src/landing/landing.css)
- Reader / App runtime tokens: [`src/styles.css`](./src/styles.css)
- Brand identity, voice, and visual index: [`brand/INDEX.md`](./brand/INDEX.md)
- Product positioning truth: [`PRODUCT.md`](./PRODUCT.md)

---

## 1. Aesthetic Posture & Brand World (`Uncut Washi Sheet`)

Interleaf is modeled on **historic interleaved Bibles**—printed Scripture bound with quiet blank leaves for lifelong study—and expressed through the **Uncut Washi Sheet** visual world (`seed:453a3eff0b6100fd`): one continuous folded sheet of Japanese kozo paper where raw `.leaf` plain text and calm Scripture reading live side by side across a single architectural crease.

### Core Principles
- **Prove permanence in one glance.** Never use SaaS phone mockups, stock photography, dashboard card walls, neon gradients, or developer-terminal clichés. Let paper texture, typography, hairlines, and live `.leaf` artifacts carry the page.
- **Scripture is the page; UI is whisper-quiet (icons > text).** Chrome recedes into warm paper/sumi margins. Use clean inline SVG / SF Symbol icons alone for universal controls (`×`, `↺`, `↗`, `‹`, with `aria-label` and `title` keyboard hints) and icon + 1 word for primary domain decisions (`Dismiss`, `Skip`, `Verify`) so actions stay unmistakable without prose. Collapse stacked chrome bars into one quiet row, never repeat visible context (no `RAW .LEAF` header bar over a Sumi Ink snippet, no repeated refs or redundant status suffixes), and never add explanatory footer sentences.
- **Clear separation of raw text and reading UI.** Raw `.leaf` source sits on full-bleed **Matte Sumi Ink (`#1B1A18`)**; calm reading, querying, and inspection sit on **Fold White / Washi Cream (`#F7F4EA`)**. Never nest a grey code card inside a paper card.
- **Strict human–AI boundary:** Raw `.leaf` syntax stays strictly explicit (`by human:<id>`, `by ai:<model>`, `verified human:<id> YYYY-MM-DD`). In rendered UIs, humans are the default and render simply as their name (`dylan`, `clara`, `pastor-mark`)—never prefixing human names with `human:`. Reserve explicit prefixed syntax (`ai:<model>`) and prominent semantic pills (`--w-ai` / `--ai` violet for AI-proposed, `--w-ok` / `--ok` green for human-`verified`) strictly for AI-authored artifacts. Verifying never erases original `by ai:...` attribution.
- **Zero-layout-shift interactivity.** Hovering, focusing, expanding rows, or switching active states must never jump, wrap toolbars, widen chips, or reflow neighboring columns.

### Hard Banned Patterns (Never Ship)
1. **No gold dots** anywhere (rejected as tacky decorative clutter). Use crisp architectural hairlines and `3px` progress bars instead.
2. **No underlined text buttons.** Never style `<button>` elements with `text-decoration: underline` or underline-only `border-bottom` rules.
3. **No doubled-up borders (resting or focused).** Never wrap bordered pills, selects, buttons, or inputs inside another bordered container, and never stack an offset `outline` around an already-bordered control.
4. **No false spatial pointers.** Never place directional arrows (`→`) on a vertical tab, rail, or sidebar item pointing horizontally across a gutter unless the arrow points to a specific horizontally aligned row. When a tab controls an entire panel or multi-pane workbench, indicate selection with a quiet surface tint, active typography, and a flush edge bar—never a misleading arrow.
5. **No decorative emojis in UI or docs.** Use minimal inline stroke SVGs only (`stroke="currentColor"` / `fill="currentColor"`).
6. **No `border-left` accent stripes on rounded cards.** Use uniform `1px` borders (or square unrounded rules on margin callouts only).
7. **No staggered right-edge toolbar columns.** Stacked right-aligned actions within a single pane (e.g. `+ Note`, `QL`, `Reset`, `Highlighted`) must share an exact `0px` right edge; keep toggle button labels invariant in width across collapsed/expanded states.
8. **Use `WASM`, not `WebAssembly`**, in UI and landing copy.
9. **No verbose chrome or redundant captions.** Never add explanatory footer sentences, redundant kickers/status suffixes, `RAW .LEAF` code-box title bars, or wordy action buttons when a clean icon (`aria-label` + `title`) and the surface ground (Paper vs. Matte Sumi Ink) already make the meaning unmistakable.
10. **No `IconSparkles` (`I.sparkles` / `"sparkles"` / `"wand.and.stars"`).** Match every icon literally to the action's meaning (`listChecks`/`checklist` for triage, `pencil`/`highlighter` for rules, `check`/`checkmark` for fixes/apply, `arrow`/`arrow.right` for convert, `search` for queries).
11. **No separator-glued UI strings (`word · word`, `a | b`).** Use flex/stack spacing, parentheses, or separate spans instead of middots or pipes in chrome.
12. **No ALL CAPS eyebrow labels or zero-padded counters (`01`, `02`) in app UI.** Use crisp sentence-case section headings and natural numerals (`1 / 4`), reserving badges strictly for exceptions (`proposed`, `draft`, validation errors) rather than plain metadata.
13. **Real switches for standalone boolean settings, monospace for machine text only.** Render on/off settings as full-row switches reusing `.space-switch` (`role="switch"`, `aria-checked`) on Web and native `Toggle` on iOS; use monospace strictly for `.leaf` source, queries, IDs, filenames, Strong's codes, and keycaps, keeping labels, menus, and dropdown options in the UI body font (`--font-ui`).

---

## 2. Material Grounds & Texture Plates

The Uncut Washi Sheet palette is built on **four physical grounds**—three subtle, seamless toroidal kozo paper texture plates (`assets/plates/`) and one matte ink surface for raw `.leaf` source:

| Ground Class / Token | Asset / Base Color | Tile Size | Role |
|---|---|---|---|
| `.il-surface-vermilion` (`--w-vermilion`) | [`assets/plates/vermilion-kozo.png`](./assets/plates/vermilion-kozo.png) over `#C33D29` | `420px × 420px` | Left editorial sheet of the Folded Crease Spread; closing provenance trust band. Paired with subtle geometric SVG fold creases (`.il-crease-svg`). |
| `.il-surface-washi` (`--w-cream`) | [`assets/plates/washi-cream.png`](./assets/plates/washi-cream.png) over `#F7F4EA` | `420px × 420px` | Right-hand study & query workbench, alternating below-the-fold sections (`#syntax`, `#portability`). |
| `.il-surface-paper` (`--w-paper`) | [`assets/plates/washi-paper.png`](./assets/plates/washi-paper.png) over `#F0EADE` | `420px × 420px` | Alternating warm-paper sections (`#one-file`, `#queries`), colophon footer, syntax sample inlays. |
| `.il-script-pane` (`--w-sumi-surface`) | Matte solid `#1B1A18` (no blotchy texture) | — | Full-bleed dark Sumi Ink surface dedicated to live raw `.leaf` syntax above the clean study UI. |

**Texture Craft Rules:**
- Kozo plates must remain fine-grained and even—never blotchy or low-frequency cloudy—so body copy and hairlines retain clean readability.
- Every raster in `assets/plates/` must carry embedded provenance metadata verified with `impeccable embed-prompt --scan assets/plates`.

---

## 3. Color System & Verified Contrast

**Never hardcode raw `#hex` or `rgba(...)` values inside component rules when a token exists.** Every foreground/background pair must meet WCAG AA (`>= 4.5:1` body, `>= 3:1` large display/UI).

### A. Flagship Landing Tokens (`src/landing/landing.css` — Uncut Washi Sheet)

#### Surfaces, Ink & Hairlines
| Token | Value | Role |
|---|---|---|
| `--w-vermilion` | `#c33d29` | Primary vermilion kozo ground, primary CTA fills, active borders |
| `--w-vermilion-deep` | `#a32e1d` | Hover fill for solid vermilion CTAs |
| `--w-vermilion-ink` | `#9d2b1b` | High-contrast vermilion text on Fold White / Washi Cream (`>= 6.1:1`) |
| `--w-fold-white` | `#f8f6e7` | Crisp bright paper fill for primary CTAs on vermilion, active progress bars, provenance specimen |
| `--w-cream` | `#f7f4ea` | Primary right-leaf study & query surface |
| `--w-paper` | `#f0eade` | Secondary warm-paper section ground & recessed table headers |
| `--w-sumi` | `#1a1a1a` | Primary ink on light washi surfaces (`>= 15.5:1`) |
| `--w-fade` | `#5c5851` | Secondary metadata, timestamps, muted labels (`>= 6.4:1` on cream) |
| `--w-on-vermilion` | `#f8f6e7` | Display headline, wordmark, and active rail ink on vermilion (`>= 4.7:1`) |
| `--w-on-vermilion-soft` | `#f6dfd4` | Lead body copy and inactive rail labels on vermilion |
| `--w-rule-vermilion` | `rgba(195, 61, 41, 0.36)` | Structural vermilion hairlines (header bottom, section dividers) |
| `--w-rule-vermilion-strong` | `#c33d29` | Major fold borders & table top rules |
| `--w-rule-sumi` | `rgba(26, 26, 26, 0.14)` | Quiet hairline dividers between rows, toolbars, and footer |
| `--w-rule-on-vermilion` | `rgba(248, 246, 231, 0.22)` | Hairline dividers on vermilion kozo |

#### Matte Sumi Ink Source Pane (`.il-script-pane`)
| Token | Value | Role |
|---|---|---|
| `--w-sumi-surface` | `#1b1a18` | Full-bleed dark ground for raw `.leaf` plain text |
| `--w-sumi-text` | `#f2ede2` | Primary `.leaf` code ink (`>= 14.5:1`) |
| `--w-sumi-muted` | `#a8a094` | Line metadata, dates, operators, ghost controls (`>= 6.4:1`) |
| `--w-sumi-anchor` | `#f07867` | `@` anchors, `#tags`, canonical refs, Strong's codes (`>= 6.5:1`) |
| `--w-sumi-ai` | `#c2a0f2` | `by ai:...` provenance tokens inside dark source (`>= 8.2:1`) |
| `[data-hot="true"]` | `rgba(240, 120, 103, 0.14)` | Subtle wash for lines matching the current query |
| `[data-focus="true"]` | `rgba(240, 120, 103, 0.24)` | Emphasized multi-line wash (`line..endLine`) for the actively inspected artifact |

#### Semantic Accents & Paper Highlights
| Token | Value | Strict Semantic Role |
|---|---|---|
| `--w-ok` / `--w-ok-soft` | `#1d6840` / `rgba(29, 104, 64, 0.1)` | Human-`verified` status, live sync connected indicator |
| `--w-ai` / `--w-ai-soft` | `#683ea1` / `rgba(104, 62, 161, 0.1)` | AI-authored `proposed` provenance **only** (never human actions) |
| `--w-hl-blue` | `rgba(84, 148, 224, 0.26)` | Inline blue phrase highlight wash (`box-decoration-break: clone`) |
| `--w-hl-gold` | `rgba(195, 140, 41, 0.22)` | Inline gold phrase highlight wash (`box-decoration-break: clone`) |

### B. App & Reading Surfaces (`src/styles.css` — `.theme-paper` & `.theme-ink`)

All Reader, Omnibox, Graph View, and Docs surfaces share the same vermilion / sumi / warm-paper / violet-AI / green-verified semantic grammar via `.theme-paper` (light) and `.theme-ink` (dark):

| Token | Paper (Light) | Ink (Dark) | Contrast vs `--bg` | Role |
|---|---|---|---|---|
| `--bg` | `#fdfcf9` | `#1b1a18` | — | Primary page & modal canvas; text on solid accent fills |
| `--subtle` | `#f4f4f2` | `#23211e` | — | Secondary surfaces, quote inlays, token bars, quiet pills, ribbons |
| `--hover` | `#ebebea` | `#2c2925` | — | Hover tint on quiet controls |
| `--border` | `rgba(24, 24, 26, 0.11)` | `rgba(242, 237, 226, 0.13)` | — | Standard 1px hairline dividers and borders |
| `--border-strong` | `rgba(24, 24, 26, 0.22)` | `rgba(242, 237, 226, 0.24)` | — | Emphasized borders, modals, inputs, hover borders |
| `--ink` | `#18181a` | `#f2ede2` | `>= 14.5:1` | Primary reading and UI ink |
| `--ink-soft` | `#575654` | `#a8a094` | `>= 6.7:1` | Secondary labels, subtitles, metadata |
| `--ink-faint` | `#6b6a65` | `#928b80` | `>= 5.1:1` | Micro-labels, verse numbers, keyboard hints, placeholders (`>= 4.7:1` on `--subtle`) |
| `--accent` / `--accent-ink` | `#c33d29` / `#9d2b1b` | `#f07867` | `4.8:1` / `6.4:1` | Primary human focus, active selection, `@` anchors, `#tags`, solid primary CTA |
| `--ai` / `--ai-soft` | `#683ea1` | `#c2a0f2` | `6.8:1` / `8.2:1` | AI-authored / `proposed` provenance **only** |
| `--ok` / `--ok-soft` | `#1d6840` | `#6cd09a` | `6.5:1` / `10.5:1` | Human-`verified` state, read indicators, passing checks |
| `--guide` / `--guide-soft` | `#8c5c19` | `#e2b868` | `5.4:1` / `10.1:1` | Calm syntax guidance, query helpers, Strong's chips |

Every solid semantic fill in Reader/App uses `color: var(--bg)` (never hardcoded `#ffffff` or `#000000`). Raw `.leaf` code surfaces in the Script Drawer (`.code-scroll`) and Docs (`.article .code-block pre`) render on full-bleed **Matte Sumi Ink (`#1b1a18`)** to maintain unmistakable separation between raw plain text and calm reading paper. Paper highlights (`--hl-gold`, `--hl-blue`, `--hl-green`, `--hl-pink`, `--hl-purple`, `--hl-orange`) render inline as translucent pencil/highlighter washes with `box-decoration-break: clone`.

---

## 4. Typography System

### Flagship Editorial & Landing Stack (`src/landing/landing.css`)

Four deliberate families, each with one strict job:

| Role | Token | Family | Scale & Rhythm | Usage |
|---|---|---|---|---|
| Display | `--w-font-display` | `Puritan` (`700`) | Hero `clamp(3.15rem, 4.75vw, 4.45rem)` / `1.03` lh / `-0.025em` tracking (`13.6ch` max); Section H2 `clamp(2rem, 3.1vw, 2.85rem)` / `1.1` lh; Wordmark `20px` / `0.14em` tracking | Editorial headlines, wordmark, section titles |
| UI & Copy | `--w-font-body` | `Source Sans 3` (`400`–`700`) | Lead `clamp(17.5px, 1.32vw, 19.5px)` / `1.54` lh; Body `16px` / `1.55` lh; Controls `12px–13.5px` / `600` weight | Pitch copy, navigation, buttons, filter selects, contrast tables |
| Scripture & Notes | `--w-font-serif` | `Literata` (`400`–`600`) | Verse preview `15.5px` / `1.56` lh; Inspected margin notes `14.5px` / `1.54–1.56` lh | Bible passages and unfolded margin note prose |
| Code & Metadata | `--w-font-mono` | `Helix Mono` (`400`–`600`) | `.leaf` source `13px` / `1.72` lh; Table dates/refs `12px`; Metadata/tags `11.5px` | `.leaf` plain text, BCV refs, Strong's codes, dates, decade years, QL |

### Reader & App Stack (`src/styles.css`)
| Role | Token | Family | Usage |
|---|---|---|---|
| Reading text | `--font-serif` | `Newsreader` (optional `Literata`) | Long-form Scripture reading (`680px` text measure inside `728px` column), verse previews |
| UI chrome | `--font-ui` | `Source Sans 3` | Sticky reader header, Omnibox, popovers, guidance |
| Code & refs | `--font-mono` | `Helix Mono` | Script Drawer, BCV refs, Strong's, query tokens, keycaps |

### Universal Typographic Rules
- **Tabular numerals:** Always apply `font-variant-numeric: tabular-nums` to dates, match counts, line numbers, decade years, and chapter grids.
- **Weight stability:** Never change `font-weight` between resting and active states on inline chips, tabs, or rows where doing so shifts neighbor widths.
- **Comfortable measure:** Cap display headlines (`13.6ch`), editorial leads (`44ch`), section subheads (`60ch`), and Reader Scripture (`680px` text measure inside `728px` column, ~66–73 CPL at `20px`).

---

## 5. Layout Architecture & Folded Crease Geometry

### First Viewport — Balanced 50/50 Folded Crease Spread (`.il-hero`)
- **Columns (desktop `> 1120px`):** `grid-template-columns: minmax(0, 1.02fr) minmax(585px, 0.98fr)` — a clean ~50/50 folded washi sheet where the pure Vermilion Kozo left leaf owns the hero narrative and the Washi Cream right leaf owns both the decade index rail and the live `.leaf` workbench.
- **Zero-pixel horizontal seam alignment across the center crease:**
  - **Top bar:** Both `.il-left-top` and `.il-right-top` are pinned to exact `height: 68px` with `1px` bottom hairlines aligned at `0px` across the center vertical crease.
  - **Bottom bar:** Both `.il-left-footer` and `.il-right-footer` share `min-height: 50px` and `12px` vertical padding with `1px` top hairlines aligned at `0px` across the center crease.
  - **Right-leaf stage (`.il-right-stage`):** Splits the right sheet into `116px minmax(0, 1fr)` — placing the 5-row `.il-decade-rail` (`repeat(5, minmax(0, 1fr))`) on a subtle Washi Paper strip directly alongside `.il-workbench` (`grid-template-rows: minmax(220px, 2fr) minmax(auto, 3fr)`). That `2fr / 3fr` ratio places the Sumi Ink / Fold White horizontal seam at exact `0px` alignment with the boundary between row `02 2006` and row `03 2019`.
- **Hero optical placement:** `.il-hero-copy` sits vertically centered inside the pure vermilion `.il-left-main` with generous left optical push (`padding-left: clamp(48px, 7vw, 112px)`), anchoring the headline cleanly toward the center crease.

### Below-the-Fold Editorial Sections
- Max container width: `.il-wrap { max-width: 1240px; margin: 0 auto; }` with responsive horizontal padding `clamp(24px, 5vw, 72px)`.
- **Scannable density & enclosed comparisons:** Keep section subheads to one crisp sentence and comparison cells to 1–2 short lines. Enclose multi-column comparison tables (`.il-contrast-table`) in a clean `1px solid var(--w-rule-vermilion)` Fold White frame with a subtle `var(--w-paper)` header bar and `1px` vertical column divider so dense side-by-side claims read cleanly without floating text walls.
- Alternating paper material rhythm:
  1. Hero Folded Crease Spread (Vermilion + Sumi Ink / Washi Cream)
  2. `#one-file` — Washi Paper (Contrast Table + 5-step Fold Sequence)
  3. `#provenance` — Vermilion Provenance Trust Band
  4. `#syntax` — Washi Cream (Interactive 6-item Syntax Anatomy)
  5. `#queries` — Washi Paper (Measured Scale Facts + Live Query Recipes)
  6. `#portability` — Washi Cream (Live Local WASM Import/Export Converter)
  7. `#library` — Washi Paper (Open `.leaf` Library Shelf)
  8. `#embed` — Washi Cream (Interactive `interleaf-embed` Playground) + Washi Paper Colophon Footer

### Responsive Breakpoints
- **`<= 1120px` (Tablet / Narrow Desktop):** Hero stacks to `1fr`, below-the-fold 2-column grids collapse to `1fr`.
- **`<= 760px` (Mobile — verified zero horizontal overflow at `390×844`):**
  - `.il-decade-rail` converts from a `124px` right-edge vertical rail into a horizontal 5-segment strip (`01 1998` – `05 2058`) with bottom `3px` progress bar (`scaleX`).
  - `.il-right-top` hides in favor of compact `.il-mobile-reader-link` in the top vermilion bar.
  - All text inputs (`textarea`, `input[type="text"]`) use `font-size: 16px` to prevent iOS Safari auto-zoom.
  - Result rows adapt to a 2-line grid (`date · ref · prov · chevron` on row 1, wrapping summary on row 2).
  - Reader modals expand to `100dvh` sheets with `env(safe-area-inset-top)` / `env(safe-area-inset-bottom)`.

---

## 6. Motion, Natural Document Scroll & Scroll Isolation

### Timing & Easing
- **Landing:** `--w-ease: cubic-bezier(0.16, 1, 0.3, 1)` (crisp paper-fold deceleration), `--w-dur: 180ms`.
- **App / Reader:** `--dur-fast: 110ms`, `--dur-base: 160ms`, `--ease: cubic-bezier(0.2, 0, 0, 1)`.
- **Reduced Motion:** Every stylesheet MUST include `@media (prefers-reduced-motion: reduce)` disabling animations and transitions; JS auto-cycle and in-page `#hash` smooth scrolling respect `prefers-reduced-motion`.

### Natural Document Scroll (Zero Scroll-Jacking)
- Landing, Docs, and Reader all use native browser document scrolling on every viewport size—never intercept `wheel` or lock `overflow: hidden` for full-page section snapping.
- On desktop (`> 1120px && >= 660px`), `.il-hero` holds exact `100dvh` height so the 50/50 Folded Crease Spread seams align cleanly on first paint while below-the-fold sections flow naturally underneath.
- Pre-mounted concealed Reader instances on `/docs` and `/landing` (`data-il-active-view="docs" | "landing"`) MUST stay strictly inert with respect to `window.scroll`, `ScrollToChapter`, `RestoreScrollAnchor`, `document` shortcuts, and deferred corpus loading until `interleaf:reader-activated` hands off control.

### Scroll Isolation Contract
- Inner scrollable panes (`.il-script-code`, `.il-ui-pane`, `.il-port-textarea`, `.il-port-output`, `.il-lib-list`, `.il-embed-code`) declare CSS `overscroll-behavior: contain` so scrolling within a scrollable pane never chains momentum into the outer page, without swallowing wheel events on non-scrolling page chrome.

---

## 7. Normalized Button System, Focus, Radii & Elevation

### Buttons (Mandatory Across All Surfaces)
Every button across Landing, Reader, Graph View, and Docs obeys one normalized scale and variant grammar:

- **Zero underlined buttons:** Never use `text-decoration: underline` or underline-only `border-bottom` on `<button>`.
- **3-step height scale:**
  - `sm` (`--w-btn-h-sm: 28px`): `0 10px` padding, `12px` UI text — compact toolbar controls, `+ Note`, `QL`, `Copy`, `Download .leaf`, `Highlight`, `Sign in`, `Create account`, tabs.
  - `md` (`--w-btn-h-md: 36px`): `0 14px` padding, `12.5px–13px` UI text — header CTA (`OPEN READER`), modal/form submits.
  - `lg` (`--w-btn-h-lg: 44px`): `0 20px` padding, `13.5px` UI text — primary hero & footer CTAs (`OPEN WEB READER`, `IMPORT YOUR NOTES`).
- **3-variant hierarchy:**
  - `solid`: Primary emphasis fill + `1px solid` matching border with AA+ foreground (`--w-fold-white` on vermilion, `--w-vermilion` on washi, `var(--accent)` + `color: var(--bg)` in Reader).
  - `outline`: Secondary emphasis `1px solid` hairline border on transparent/canvas fill.
  - `ghost`: Tertiary emphasis `1px solid transparent`, revealing a calm flat hover wash (`rgba(26, 26, 26, 0.06)` on cream; `rgba(242, 237, 226, 0.08)` on Sumi Ink) — never an underline.
- **Uniform craft:** `inline-flex`, centered alignment, `font-weight: 600`, consistent radius (`4px` on Landing), `white-space: nowrap`, invariant width/weight across all states.
- **Single-select active inversion & CTA hierarchy:** On sections without a competing solid Vermilion CTA (`.il-step-cell` in `#one-file`, `.il-anatomy-row` in `#syntax`, `.il-qtab-btn` in `#queries`), invert the single active selector cleanly to solid Vermilion (`--w-vermilion` fill, `--w-on-vermilion` text). On sections that HAVE a primary Vermilion CTA (e.g. `#portability`'s `Sign in to import` / `Import to my .leaf`), invert active preset/format selector tabs (`.il-preset-btn[aria-pressed="true"]`) to **Matte Sumi Ink (`--w-sumi-surface` + `--w-sumi-text`)** so Vermilion remains the single unmistakable primary CTA and secondary actions (`Upload file`, `Download`) read clearly via unified light-surface `outline` (`#fffefa` fill, `rgba(26,26,26,0.28)` border, `--w-sumi` text) ahead of `ghost` utilities (`Copy`, `Reset`). Reserve subtle washes for multi-active filter controls (`.il-qselect`), expanded rows, and the hero `.il-decade-rail` (adjacent to the Vermilion left leaf).

### Flush Single-Border Focus (Zero Doubled Borders)
- **Bordered controls** (`.il-qselect`, buttons with borders, inputs, `.il-step-cell`): MUST NOT draw an offset focus `outline` around the border. Use `outline: none` and strengthen the existing border flush:
  ```css
  outline: none;
  border-color: var(--w-vermilion); /* or var(--w-fold-white) on vermilion / var(--w-sumi-text) on sumi */
  box-shadow: inset 0 0 0 1px var(--w-vermilion);
  ```
- **Unbordered controls** (nav links, footer links, `.il-result-row`): Use crisp `2px solid var(--w-vermilion)` (`outline-offset: 2px`, or `-2px` inside scrollable containers so rings never clip).

### Shapes & Radii
- **Landing (Uncut Washi Sheet):** Sharp fine-paper corners — `--w-rad-xs: 4px`, `--w-rad-sm: 4px`, `--w-btn-radius: 4px`.
- **Reader / App (`src/styles.css`):** 5-token fine-paper scale — `--radius-xs: 4px`, `--radius-sm: 4px`, `--radius-md: 6px`, `--radius-lg: 8px`, `--radius-pill: 999px`.

### Elevation & Z-Index Ladder (App Surfaces)
Landing uses **zero drop shadows**—depth comes strictly from surface ground contrast (Vermilion vs Sumi Ink vs Washi Cream) and `1px` hairlines. Reader/App surfaces use warm ink shadows (`rgba(28, 24, 20, …)` in Paper; deep black in Ink) and a strict semantic z-index ladder:
- `--z-nav: 35` — sticky reader header
- `--z-dock: 40` — floating selection dock & graph toast
- `--z-popover: 45` — chapter/display popovers (backdrop `44`)
- `--z-ac: 50` — inline autocomplete popovers
- `--z-drawer: 55` — script drawer
- `--z-modal: 60` — `⌘K` omnibox modal

---

## 8. Signature Components & Interactive Patterns

### 1. Decade Rail & Directional Sync (`.il-decade-rail`)
- Anchored inside the **left edge of the right Washi sheet** (`.il-right-stage`, `116px` wide, `rgba(240, 234, 222, 0.58)` subtle Washi Paper ground with `1px solid var(--w-rule-sumi)` right rule), visually binding the 60-year timeline directly to the live `.leaf` workbench.
- 5 equal full-height rows (`01 1998` – `05 2058`), separated by inset hairlines (`left: 14px; right: 14px; background: var(--w-rule-sumi)`).
- Inactive rows use Sumi Black years (`--w-sumi`) and Ink Fade labels (`--w-fade`); the active row shifts to a calm vermilion wash (`rgba(195, 61, 41, 0.09)`), Vermilion Ink numbers/years (`--w-vermilion-ink`), and a `3px` vermilion progress edge flush against the workbench (`5.5s` smooth auto-advance, pausing immediately on interaction). **No horizontal pointer arrow (`→`)**, since each decade updates the whole dual-pane workbench rather than the single row adjacent to it.
- Switching folds triggers a subtle horizontal slide-in (`il-sync-slide`, `280ms`) on the verse preview and results list, reinforcing left→right causality.

### 2. Dual-Pane Synchronized Live Workbench (`.il-workbench`)
- **Top (`2fr` — `.il-script-pane`):** Full-bleed Matte Sumi Ink raw `.leaf` source (`dylan-bible.leaf` or authenticated user's `personal.leaf`) with real `tokenizeScriptLine` highlighting, `Copy`, and `Download .leaf`.
- **Bottom (`3fr` — `.il-ui-pane`):** Compact Fold White interactive study & query workspace:
  1. **Single-line Account & Action strip (`.il-account-bar`):** `route.bible  Sign in  Create account` (or live sync status + `My .leaf` / `Demo` toggle when signed in) on the left; solid vermilion `+ Note` CTA on the right. Supports real OAuth 2.1 + PKCE (`startAccountOAuthSignIn(..., "/landing")`) and live note writes via `insertIntoRefBlock` + `UserLeafDO`.
  2. **Single-line Visual Query Builder (`.il-qbuilder`):** Four native `<select>` building blocks (`Notes` / `Romans` / `Anyone` / `Any tag`) with **zero filler prepositions** (`in`/`by`/`with`), paired on the **same single row** with compact match count (`4 matches`) and a fixed-width `QL` toggle button (keeping exact `0px` right-edge alignment across `+ Note`, `QL`, `Reset`, and `Highlighted`). Expanding `QL` reveals a standalone bordered `.il-ql-input` beside a sibling `Reset` button (never a bordered button wrapped inside a bordered input box).
  3. **Unboxed Scripture Preview (`.il-verse-stage`):** `Romans 8:1–2 BSB` + `Highlighted`/`Highlight` toggle directly on Fold White paper (no inner box).
  4. **Inline Artifact / Note Inspector (`.il-results-list`):** Hairline-separated rows (`date · ref · summary · provenance · chevron`). Clicking or pressing `Enter`/`Space` unfolds the full artifact right inside the row (`aria-expanded="true"`):
     - Multi-line outline notes render as clean `Literata` bullets with formatted `[[REF]]` links and `(G2631)` Strong's codes.
     - Marks render with inline highlight washes; chains and xrefs render with crisp inline SVG arrows (`→` / `↔`, never ugly raw ASCII `->`).
     - Quiet borderless mono footer shows `#tags`, provenance (`dylan · 2006-09-18` for humans; prominent `ai:... · proposed` or `ai:... · verified by dylan` pills for AI), and exact source line range (`L08–10`).
     - Expanding a row simultaneously scrolls the top Sumi Ink `.leaf` pane and highlights every line in `line..endLine` (`data-focus="true"`).
     - Clicking `Verify` on an AI-proposed row targets that specific line (`verifyLineInSource`) while preserving original `by ai:...` attribution.

### 3. Omnibox (`⌘K`) & Reader Layer 0 (`src/styles.css`)
- **Layer 0 (Book):** Sticky 3-control header (`passage`, `⌘K`, `Aa`, `script`), generous vertical reading rhythm, wide-margin Tufte sidenotes on desktop (`>= 1120px`), compact inline margin indicators below.
- **Omnibox (`⌘K` — Dual-Register Workbench):** Theme-matched (`--bg`) command header with accent caret and `>` (Commands) / `Filter` / `×` controls, separated by a `1.5px` accent fold crease from a desktop `56/44` vertical split (collapsing cleanly to single-column at `<= 780px`):
  - **Left register (Fold White / Ink):** Zero-card hairline-separated Study Index (conditional Inbox counts + live Study counts + active `#tags`) when empty; grouped 4-section Command Palette (`Study`, `Engrave & Share`, `View`, `Spaces & Sync`) when prefixed with `>`; flat flush top-hit CTA and grouped search results when searching (never letting app commands hijack common Scripture words). Active selection uses a soft tinted wash (`--accent-soft` or `--ai-soft`)—never a side-tab bar or loud full-saturation block.
  - **Right register (Washi Paper / Ink subtle):** Live Study Preview synced to arrow keys and pointer hover (`OmniHoverAt`), rendering Matte Sumi Ink `.leaf` snippets, `Newsreader` serif verse excerpts with real inline phrase highlights, and Paper/Ink theme specimen previews.
- **Unified query bar:** Committed tokens, inline enum `<select>` chips, and rule-pin swatches live in **one** `.token-bar` strip with zero-shift fixed-height (`18px`) completion detail below.
- **Valid semantics:** Never nest `<button>` inside `<button>` (use `div[role="button"]` on container rows holding inline action buttons like `Verify`).

---

## 9. Verification & Asset Provenance Checklist

Before claiming any UI or design change done, verify:
1. **TypeScript & Tests:** `bun run typecheck` (or full `bun run check` before shipping).
2. **Design & Anti-Slop Lint:** `impeccable detect --json src/landing/landing-page.ts src/landing/landing.css` MUST return `[]`.
3. **Raster Provenance:** `impeccable embed-prompt --scan assets/plates` MUST report `0 missing`.
4. **Visual Inspection:** Capture and inspect desktop (`1440×900`, resting + expanded inspector states) and true mobile (`390×844` via CDP emulation, `scrollWidth === 390`).
5. **Contrast & Motion:** Confirm AA+ contrast on Vermilion, Fold White, Washi Paper, and Sumi Ink; confirm `prefers-reduced-motion` disables transitions and auto-cycle.
