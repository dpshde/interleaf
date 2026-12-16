---
for: Designing or changing UI layout, typography, Paper/Ink colors, icons, or OG/marketing graphics.
---

# Visual Language

Source of truth for all CSS tokens: `src/styles.css` (`.theme-paper` and `.theme-ink`). Do not invent one-off hex colors when a token exists.

## Posture: Calm Book-Style Reader
- **Scripture is the page; UI is whisper-quiet.** Chrome recedes into warm paper/ink margins (sticky 3-control header, wide-margin Tufte sidenotes, floating selection dock that appears only when text is selected).
- **Protect reading flow.** Avoid modal clutter, heavy drop shadows, dashboard cards, or noisy badges on the reading surface.
- **Icons:** Clean, minimal inline SVGs only. No emojis in UI.

## Typography
- **Reading text:** `Newsreader` (serif) — generous measure and book-like rhythm.
- **UI chrome:** `Plus Jakarta Sans` (sans) — quiet, legible, small-scale controls.
- **`.leaf` syntax, refs, shortcuts:** `IBM Plex Mono` (monospace).

## Semantic Color Roles
Colors carry meaning across both **Paper** (`#fdfcfa` bg, `#221f1c` ink) and **Ink** (`#181716` bg, `#ece9e3` ink):
- **Vermilion (`--accent`):** Primary human focus, active selection, `@` anchors, and tags.
- **Violet (`--ai`):** AI-authored / `proposed` provenance. Never use violet for ordinary human actions.
- **Green (`--ok`):** Human-`verified` state and passing checks.
- **Ochre (`--guide`):** Calm syntax suggestions and writing guidance (never red compiler alarms).
- **Paper highlights (`--hl-gold`, `--hl-blue`, `--hl-green`, `--hl-pink`, `--hl-purple`, `--hl-orange`):** Translucent washes meant to read like colored pencil or highlighter on paper, never opaque pills.
