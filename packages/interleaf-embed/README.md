# interleaf-embed

Drop-in `<interleaf-passage>` Web Component for rendering plain-text `.leaf` Bible study snippets on any web page, powered by [`interleaf`](https://github.com/dpshde/interleaf) (single-source-of-truth Rust/WASM parser & `v11n: eng` bounds) and [`@faith-tools/bible-sdk`](https://github.com/cameronapak/bible-sdk).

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
  xref -> ROM.5.1, JHN.3.18 [rel parallel, by source:tsk]
  note: #justification
    - Forensic acquittal shifts Paul out of ch. 7's defeat into union with Christ.
    - Answers [[ROM.5.16]].
  </pre>
</interleaf-passage>
```

The raw `.leaf` text lives in light DOM so it remains readable with JavaScript off, in RSS feeds, or decades from now.

## Drop-In Auto-Linker (`autolinkScripture`)

Turn bare Scripture references (`Romans 8:1-2`, `Isa. 52:13–53:12`, `1 Cor 13:4-7`) anywhere in a blog post into progressive-enhancement links with hover/click Uncut Washi passage previews and one-click `.leaf` anchor copy—powered by Rust `booksCatalog()` + `parseRef()` with zero duplicated book tables:

```js
import { autolinkScripture } from "interleaf-embed";

const handle = await autolinkScripture({
  root: document.querySelector("article"),
  version: "BSB",
  theme: "auto",
  matchChapters: true, // optional: also link `Psalm 23`, `Romans 8`
});
```

## Customization

- **Attributes:** `version`, `theme` (`light | dark | auto`), `expand` (`notes | xrefs | reads | chains | raw`), `editable`, `source`, `verse-numbers` (`show | hide`), `headings` (`show | hide`), `red-letter` (`on | off`), `publisher-notes` (`show | hide`)
- **JS properties & events:** `.leafSource`, `.editable`, `.engine`, `.bibleProvider`, `.scriptureSource`, `interleaf-load`, `interleaf-change`
- **CSS custom properties (`--il-*`):** `--il-bg`, `--il-max-width`, `--il-font-sans`, `--il-font-serif`, `--il-font-mono`, `--il-font-size`, `--il-line-height`, `--il-ink`, `--il-ink-soft`, `--il-ink-faint`, `--il-hover`, `--il-border`, `--il-border-strong`, `--il-rule-top`, `--il-popover-bg`, `--il-accent`, `--il-accent-ink`, `--il-ai`, `--il-ai-soft`, `--il-ok`, `--il-red-letter`, `--il-hl-gold`…`--il-hl-orange`, `--il-raw-bg`, `--il-raw-ink`, `--il-raw-muted`
- **CSS `::part(...)` hooks:** `sheet`, `doc-header`, `block`, `header`, `ref`, `version`, `author`, `scripture`, `mark`, `mark-<style>`, `bar`, `tab`, `tab-notes`, `tab-xrefs`, `tab-reads`, `tab-chains`, `tab-raw`, `tab-active`, `source`, `panel`, `panel-<id>`, `note`, `xref`, `chain`, `preview`, `raw`, `raw-code`, `raw-editor`
- **Icon slots:** `icon-notes`, `icon-xrefs`, `icon-reads`, `icon-chains`, `icon-raw`

Full documentation: [interleaf.bible/docs/automate/embed](https://interleaf.bible/docs/automate/embed)

## License

MIT
