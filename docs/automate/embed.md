---
title: "Embed Widget"
description: "Render any .leaf snippet as a calm, drop-in reading widget on any web page using interleaf-embed, interleaf (Rust WASM), and @faith-tools/bible-sdk."
section: "Automate"
order: 14
---

# Embed Widget

**`interleaf-embed`** ships a single framework-agnostic custom element — **`<interleaf-passage>`** — that renders plain-text `.leaf` annotations over live Scripture on any web page. Edit anything in `</>` below or switch tabs to try it live:

```interleaf live
by human:dylan

@ROM.8.1-2
  mark blue "no condemnation" #justification [tr BSB]
  mark gold "law of the Spirit of life" #spirit [tr BSB]
  xref -> ROM.5.1, JHN.3.18 [rel parallel, by source:tsk]
  xref -> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]
  note: #justification
    - Forensic acquittal shifts Paul out of ch. 7's defeat into union with Christ.
    - "No condemnation" (G2631 katakrima) answers [[ROM.5.16]].
```

It is a thin consumer package with zero bundled runtime dependencies and two peer dependencies:

- **`interleaf`** — Interleaf's zero-dependency Rust WASM engine for `.leaf` parsing, canonical reference normalization, strict human/AI blame, and offline 85-book `v11n: eng` verse bounds.
- **`@faith-tools/bible-sdk`** — unified Bible text providers (AO Lab Free Use Bible API by default with no API key, plus optional YouVersion, `fetch.bible`, and `bible-api.com`), required publisher attribution, cache-TTL enforcement, and lazy Scripture previews.

## Install

```bash
npm install interleaf-embed interleaf @faith-tools/bible-sdk
```

## Quickstart

Register `<interleaf-passage>` once in your entry script:

```js
import { defineInterleafPassage } from "interleaf-embed";

defineInterleafPassage();
```

Then place any Part I `.leaf` snippet inside the element's light DOM:

```html
<interleaf-passage version="BSB">
  <pre>
by human:dylan

@ROM.8.1-2
  mark blue "no condemnation" #justification [tr BSB]
  mark gold "law of the Spirit of life" #spirit [tr BSB]
  xref -> ROM.5.1, JHN.3.18 [rel parallel, by source:tsk]
  xref -> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]
  note: #justification
    - Forensic acquittal shifts Paul out of ch. 7's defeat into union with Christ.
    - "No condemnation" (G2631 katakrima) answers [[ROM.5.16]].
  </pre>
</interleaf-passage>
```

Because the raw `.leaf` text lives inside `<pre>` in light DOM, the snippet remains human-readable with JavaScript disabled, in RSS readers, or decades from now. When the custom element upgrades, it renders into Shadow DOM with:

- **Inline marks across any translation:** Phrase marks highlight across red-letter and poetry elements; quotes authored in another translation degrade gracefully to quiet verse-level chips instead of disappearing.
- **Cross-chapter pericopes:** Spans like `@ISA.52.13-53.5` split automatically across chapter boundaries using the embedded `v11n: eng` table and stitch cleanly with chapter dividers.
- **One compact row beneath the passage:** Minimal icon triggers open margin notes, cross-references, read logs, chains, or the Matte Sumi Ink `Raw` view on demand, alongside a compact translation/attribution popover.
- **Lazy cross-reference previews:** Clicking any `xref` or inline `[[REF]]` loads its passage via `<bible-sdk-passage>` only when requested—zero upfront fan-out requests.
- **Honest human–AI provenance:** Unverified `ai:*` marks render with a violet dotted underline and `proposed` label; human-verified AI artifacts preserve original AI attribution in green.

## Providers & Pre-Loaded Engine

AO Lab's Free Use Bible API (`BSB` default, 1,000+ free-use translations, no API key) is configured out of the box. Pass any `@faith-tools/bible-sdk` provider—or reuse an already-loaded `interleaf` engine—globally or per element:

```js
import { loadInterleaf } from "interleaf";
import { createYouVersionProvider } from "@faith-tools/bible-sdk";
import { defineInterleafPassage } from "interleaf-embed";

const engine = await loadInterleaf();
const provider = createYouVersionProvider({ yvpPublicAppKey: "your-public-key" });

defineInterleafPassage({ engine, provider });
```

You can also assign `.bibleProvider`, `.scriptureSource`, `.engine`, or `.leafSource` directly on any `<interleaf-passage>` element instance.

## Opt-In Live Editing (`editable`)

By default `<interleaf-passage>` is read-only so embedded passages stay calm and stateless. Add the `editable` attribute for playgrounds, interactive docs, or host apps that persist edits:

```html
<interleaf-passage version="BSB" editable>
  <pre>
by human:dylan

@PSA.23.1-4
  mark gold "I shall not want" #providence [tr BSB]
  </pre>
</interleaf-passage>
```

When `editable` is set, the `Raw` panel becomes a live syntax-highlighted editor with a `Reset` button when modified, re-rendering marks, notes, and cross-references above with zero flicker (via TTL-aware synchronous cache peeks) and dispatching `interleaf-change`:

```js
document.querySelector("interleaf-passage").addEventListener("interleaf-change", (event) => {
  const { source, document: parsed } = event.detail;
  console.log(parsed.artifacts.length, source);
});
```

## Attributes & Events

| Attribute | Default | Purpose |
| --- | --- | --- |
| `version` | Provider default (`BSB`) | Translation ID for the active `bible-sdk` provider (e.g. `BSB`, `eng_kjv`, `eng_web`). |
| `theme` | `light` | `light`, `dark`, or `auto` (follows `prefers-color-scheme`). |
| `expand` | None | Initial panel to open (`notes`, `xrefs`, `reads`, `chains`, or `raw`). |
| `editable` | Off | Makes the `Raw` panel a live syntax-highlighted `.leaf` editor. |
| `source` | Light DOM | Optional attribute alternative to placing `.leaf` inside `<pre>`. |
| `verse-numbers` | `show` | `hide` hides superscript verse numbers. |
| `headings` | `show` | `hide` hides publisher section headings. |
| `red-letter` | `on` | `off` removes red-letter coloring on words of Jesus. |
| `publisher-notes` | `show` | `hide` hides upstream publisher footnote buttons. |

Events dispatched by `<interleaf-passage>`:

- `interleaf-load` — `{ blocks, artifacts, versionId }` after initial passage fetches settle.
- `interleaf-change` — `{ source, document }` when edited in `editable` mode (bubbles and crosses shadow boundaries).

## Styling, CSS Parts & Icon Slots

Every visual token inherits `--il-*` custom properties from the host page so the widget adapts to any site without breaking encapsulation:

```css
interleaf-passage {
  --il-bg: transparent;
  --il-font-serif: "Literata", Georgia, serif;
  --il-font-size: 1.05rem;
  --il-accent: #c33d29;
  --il-max-width: 42rem;
}

/* Hide the Raw tab on read-only embeds */
interleaf-passage::part(tab-raw) {
  display: none;
}
```

### CSS Custom Properties (`--il-*`)

- **Layout & typography:** `--il-bg`, `--il-max-width`, `--il-font-sans`, `--il-font-serif`, `--il-font-mono`, `--il-font-size`, `--il-line-height`
- **Ink & hairlines:** `--il-ink`, `--il-ink-soft`, `--il-ink-faint`, `--il-hover`, `--il-border`, `--il-border-strong`, `--il-rule-top`, `--il-popover-bg`
- **Semantics:** `--il-accent`, `--il-accent-ink`, `--il-ai`, `--il-ai-soft`, `--il-ok`, `--il-red-letter`
- **Highlight washes:** `--il-hl-gold`, `--il-hl-blue`, `--il-hl-green`, `--il-hl-pink`, `--il-hl-purple`, `--il-hl-orange`
- **Raw `.leaf` pane:** `--il-raw-bg`, `--il-raw-ink`, `--il-raw-muted`

### CSS Parts (`::part(...)`)

`sheet`, `doc-header`, `block`, `header`, `ref`, `version`, `author`, `scripture`, `mark`, `mark-<style>`, `bar`, `tab`, `tab-notes`, `tab-xrefs`, `tab-reads`, `tab-chains`, `tab-raw`, `tab-active`, `source`, `panel`, `panel-notes`, `panel-xrefs`, `panel-reads`, `panel-chains`, `panel-raw`, `note`, `xref`, `chain`, `preview`, `raw`, `raw-code`, `raw-editor`

### Named Icon Slots

Swap any tab icon by slotting your own SVG into `icon-notes`, `icon-xrefs`, `icon-reads`, `icon-chains`, or `icon-raw`:

```html
<interleaf-passage version="BSB">
  <svg slot="icon-notes" viewBox="0 0 16 16" aria-hidden="true">...</svg>
  <pre>...</pre>
</interleaf-passage>
```
