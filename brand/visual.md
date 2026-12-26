---
for: Designing or changing UI layout, typography, colors, textures, buttons, icons, or marketing graphics.
---

# Visual Language

Binding master specification: [`DESIGN.md`](../DESIGN.md).
Runtime CSS token sources of truth:
- **Landing / Flagship Brand (`Uncut Washi Sheet`):** [`src/landing/landing.css`](../src/landing/landing.css)
- **Reader / Omnibox / Graph / Docs (`Paper` & `Ink`):** [`src/styles.css`](../src/styles.css)

Do not invent one-off hex colors, ad-hoc button sizes, or extra border wrappers when a token exists.

## Posture: Uncut Washi Sheet & Calm Book Reader
- **Two surfaces, one craft:** The landing page presents an asymmetric **Folded Crease Spread**—a Vermilion Kozo left sheet (`#C33D29`) paired across a crisp vertical crease with a dual-pane right workbench (**Matte Sumi Ink `#1B1A18`** raw `.leaf` syntax on top, **Fold White `#F7F4EA`** calm study UI below). Inside the Reader, Scripture owns the page while chrome recedes into warm Paper/Ink margins.
- **Material textures:** Landing grounds use fine-grained, seamless toroidal kozo paper plates (`assets/plates/vermilion-kozo.png`, `washi-cream.png`, `washi-paper.png`) with embedded provenance—never blotchy clouds or stock photos.
- **Zero drop-shadow clutter on Landing:** Establish hierarchy through ground contrast, typography scale, and `1px` hairlines aligned at `0px` across structural seams.

## Non-Negotiable Visual Rules
- **No gold dots:** Never use gold indicator dots anywhere. Use architectural hairlines and `3px` progress bars.
- **No false spatial pointers:** Never place directional arrows (`→`) on vertical tabs or rail buttons pointing horizontally across a border unless they point to a specific aligned row; when a tab controls an entire multi-pane workspace, use a calm surface tint, active text color, and flush edge bar instead.
- **No underlined text buttons:** Never style `<button>` elements with `text-decoration: underline` or underline-only `border-bottom`. Follow the normalized 3-size (`sm` 28px / `md` 36px / `lg` 44px) × 3-variant (`solid` / `outline` / `ghost`) button system in `DESIGN.md`, with consistent `4px` radius (Landing), `font-weight: 600`, exact `0px` right-edge alignment across stacked pane actions, and zero layout shift.
- **No doubled-up borders (resting or focused):** Never wrap bordered selects, chips, buttons, or inputs inside another bordered box, and never stack an offset focus `outline` around a bordered control—strengthen the single border flush (`inset 0 0 0 1px`) on `:focus-visible`.
- **Clean inline SVGs only; icons over text (zero sparkles):** Minimal stroke SVGs (`stroke="currentColor"` / `fill="currentColor"`) and SF Symbols on iOS. Never decorative emojis, never `IconSparkles` (`I.sparkles` / `"sparkles"` / `"wand.and.stars"`), and never raw ASCII `->` / `<->` in rendered reading UI (render inline SVG arrows). Pick a literal icon for every action, prefer icon-only controls (`aria-label` + `title`) over text-heavy toolbars, omit redundant headers/`RAW .LEAF` title bars/footer explainer copy, use `role="switch"` (`.space-switch` / iOS `Toggle`) for standalone boolean settings, and never join UI labels with `·` or `|` separators or ALL CAPS eyebrows (`DESIGN.md` §1).

## Typography
- **Landing (Uncut Washi Sheet):** `Puritan` (display headlines & wordmark), `Source Sans 3` (UI chrome & copy), `Literata` (Scripture & inspected margin notes), `Helix Mono` (`.leaf` syntax, timestamps, refs, QL).
- **Reader & App:** `Newsreader` (Scripture reading), `Source Sans 3` (UI chrome), `Helix Mono` (code, refs, shortcuts).
- Always use `font-variant-numeric: tabular-nums` on years, dates, match counts, and line numbers.

## Semantic Color Roles
Colors carry the same meaning across Uncut Washi Sheet (`--w-*`) and Reader Paper/Ink (`--*`):
- **Vermilion (`--w-vermilion` `#C33D29` / `--accent` `#C33D29`):** Editorial ground, primary human focus, `@` anchors, `#tags`, active controls.
- **Sumi Ink (`--w-sumi` `#1A1A1A` / `--w-sumi-surface` `#1B1A18`):** Primary ink and full-bleed raw `.leaf` source surface (Landing workbench, Reader Script Drawer, Docs code blocks).
- **Violet (`--w-ai` `#683EA1` / `--ai` `#683EA1` / `#C2A0F2`):** AI-authored `proposed` provenance **only**. Never use violet for human actions.
- **Green (`--w-ok` `#1D6840` / `--ok` `#1D6840` / `#6CD09A`):** Human-`verified` state, live sync connected status, passing checks.
- **Paper highlights (`--w-hl-blue`, `--w-hl-gold`, `--hl-*`):** Translucent inline washes with `box-decoration-break: clone`, never opaque pills.
