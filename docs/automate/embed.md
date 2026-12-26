---
title: "Embed Widget"
seoTitle: "Embed Annotated Bible Passages on Any Site with <interleaf-passage> (.leaf)"
description: "Drop the framework-agnostic <interleaf-passage> Web Component and autolinkScripture onto any web page to render interactive plain-text .leaf Scripture highlights and margin notes."
section: "Automate"
order: 15
---

# Embed Widget

**`interleaf-embed`** renders plain-text `.leaf` over live Scripture via one framework-agnostic custom element: **`<interleaf-passage>`**. Edit inside `</>` or switch tabs below:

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

## Install

```bash
npm install interleaf-embed interleaf @faith-tools/bible-sdk
```

## Quickstart

```js
import { defineInterleafPassage } from "interleaf-embed";

defineInterleafPassage();
```

```html
<interleaf-passage version="BSB">
  <pre>
by human:dylan

@ROM.8.1-2
  mark blue "no condemnation" #justification [tr BSB]
  xref -> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]
  note: #justification
    "No condemnation" (G2631 katakrima) answers [[ROM.5.16]].
  </pre>
</interleaf-passage>
```

Raw `.leaf` stays readable in light-DOM `<pre>` without JS or in RSS; once upgraded, Shadow DOM adds inline marks, cross-chapter stitching, lazy `<bible-sdk-passage>` previews, and `proposed`/`verified` provenance.

## Providers, Pre-Loaded Engine & `editable`

AO Lab Free Use Bible API (`BSB`, 1,000+ translations, no key) runs by default. Pass any `@faith-tools/bible-sdk` provider or shared `interleaf` engine, and add `editable` to emit `interleaf-change` (`{ source, document }`):

```js
import { loadInterleaf } from "interleaf";
import { createYouVersionProvider } from "@faith-tools/bible-sdk";
import { defineInterleafPassage } from "interleaf-embed";

const engine = await loadInterleaf();
const provider = createYouVersionProvider({ yvpPublicAppKey: "your-public-key" });
defineInterleafPassage({ engine, provider });
```

## Drop-In Auto-Linker (`autolinkScripture`)

For essays, church sites, and blogs with bare prose references (`Romans 8:1-2`, `Isa. 52:13–53:12`, `1 Cor 13:4-7`), `autolinkScripture()` scans a DOM subtree via Rust `booksCatalog()` + `parseRef()` (validating all 85 canonical books without duplicating `v11n` tables) and attaches hover/click Uncut Washi passage cards with one-click `.leaf` anchor copy:

```js
import { autolinkScripture } from "interleaf-embed";

await autolinkScripture({
  root: document.querySelector("article"),
  version: "BSB",
  theme: "auto",
  matchChapters: true, // optional: also link bare chapters like `Psalm 23`
});
```

Use `findScriptureRefs(engine, text, { matchChapters })` directly when scanning text on the server or inside static site generators.

## Attributes & Events

| Attribute / Event | Default | Purpose |
| --- | --- | --- |
| `version` | `BSB` | Active `bible-sdk` translation ID (`BSB`, `eng_kjv`, `eng_web`) |
| `theme` | `light` | `light`, `dark`, or `auto` |
| `expand` | None | Initial open panel (`notes`, `xrefs`, `reads`, `chains`, `raw`) |
| `editable` | Off | Live syntax-highlighted Raw `.leaf` editor + Reset |
| `source` | Light DOM | Attribute alternative to `<pre>` |
| `verse-numbers` / `headings` / `publisher-notes` | `show` | Pass `hide` to hide |
| `red-letter` | `on` | Pass `off` to disable red-letter coloring |
| `interleaf-load` / `interleaf-change` | CustomEvent | `{ blocks, artifacts, versionId }` on settle; `{ source, document }` on edit |

## Styling, `::part(...)` & Icon Slots

```css
interleaf-passage {
  --il-bg: transparent;
  --il-font-serif: "Literata", Georgia, serif;
  --il-accent: #c33d29;
  --il-max-width: 42rem;
}

/* Hide the Raw tab on read-only embeds */
interleaf-passage::part(tab-raw) {
  display: none;
}
```

- **Tokens:** `--il-bg`, `--il-max-width`, `--il-font-{sans,serif,mono,size}`, `--il-line-height`, `--il-ink{,-soft,-faint}`, `--il-border{,-strong}`, `--il-accent{,-ink}`, `--il-ai{,-soft}`, `--il-ok`, `--il-hl-{gold,blue,green,pink,purple,orange}`, `--il-raw-{bg,ink,muted}`.
- **Parts:** `sheet`, `doc-header`, `block`, `header`, `ref`, `version`, `author`, `scripture`, `mark`, `mark-<style>`, `bar`, `tab`, `tab-{notes,xrefs,reads,chains,raw,active}`, `source`, `panel`, `panel-{notes,xrefs,reads,chains,raw}`, `note`, `xref`, `chain`, `preview`, `raw`, `raw-code`, `raw-editor`.
- **Icon slots:** `icon-notes`, `icon-xrefs`, `icon-reads`, `icon-chains`, `icon-raw`.
