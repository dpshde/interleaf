# Third-Party Notices & Data Licenses

All original Interleaf source code, specification documents (`SPEC.md`, `STABILITY.md`), conformance test vectors (`vectors/`), Rust crates (`crates/`), language SDKs (`packages/`), CLI (`cli/`), editor integrations (`editors/`), web reader (`src/`), Cloudflare Workers (`worker/`, `capture/`), and iOS app code (`ios/`) are licensed under the **MIT License** (see [`LICENSE`](./LICENSE)).

The published engine packages (`interleaf-core`, `interleaf-import`, `interleaf`, `interleaf-embed`, `interleaf-core` on PyPI, `InterleafCore` SwiftPM, `bible.interleaf:interleaf-android`) contain **only** MIT-licensed code and do **not** bundle the third-party datasets or fonts below.

The repository also includes optional bundled Scripture study datasets and fonts used by the web reader, iOS app, and offline CLI passage commands. Those assets retain their respective upstream licenses and are **not** relicensed under MIT:

---

## Scripture & Study Datasets

| Asset path(s) | Upstream source | License | Attribution / terms |
| --- | --- | --- | --- |
| `src/data/corpus.json`, `src/data/corpus-seed.json`, `cli/internal/bible/bsb.dat.gz` | **Berean Standard Bible (BSB)** (`BSB-publishing/bsb-data`) | **CC0 1.0 Public Domain** | Dedicated to the public domain via CC0 1.0 (`https://berean.bible/`). |
| `src/data/corpus.json` | **King James Version (KJV)** | **Public Domain** | Public domain (outside UK Crown copyright). |
| `src/data/strongs-lexicon.json`, `src/data/strongs-align.json`, Strong's definitions embedded in `src/data/corpus.json` | **OpenScriptures Strong's Hebrew & Greek Dictionaries** (`openscriptures/strongs`) + BSB word alignment (`BSB-publishing/bsb-data`) | **CC-BY-SA** (OpenScriptures Strong's) + **CC0 1.0** (BSB alignment) | Derivatives or redistributions of the Strong's lexicon files must preserve attribution to OpenScriptures (`https://github.com/openscriptures/strongs`) and share alike under CC-BY-SA. |
| `src/data/route-bible-suggestions.json` | **OpenBible.info** cross-references & topical data (`openbibleinfo`), BSB chapter overviews (`CC0`), and historical confession proofs (Public Domain) | **CC-BY 4.0** (OpenBible.info) + **CC0 / Public Domain** | Cross-reference and topical weights derived from OpenBible.info (`https://www.openbible.info/labs/`), used under Creative Commons Attribution 4.0 International (CC-BY 4.0). |
| `src/data/search-pack.json.br`, `cli/internal/bible/search-pack.json.gz`, `vectors/search-v6-det.json` | **`urim-search` `v10-Det` SearchPackV3** (`SearchPackV3` index over BSB/KJV, CC0 `bc1695` catechism proofs, full-canon Context Guard, leak-checked demand-denoised OpenBible.info topics, and systematic modern/theological OOV bridges) | **MIT / CC0 / CC-BY 4.0** (OpenBible.info) | Built offline from BSB CC0 Public Domain text, CC0 1.0 `bc1695-modernized` catechism proofs (`symbolics.dev`), Public-Domain theological/ethical lexicon concepts, and OpenBible.info topical data (`https://www.openbible.info/topics/`, CC-BY 4.0) via `dpshde/urim-search`. |
| `src/data/extract-pack.json.br` | **Google Research `google/bert_uncased_L-4_H-128_A-2`** (fine-tuned & QAT-quantized into `il-bert-q8-v1` over BSB/KJV CC0 + open study text) | **Apache-2.0** | Base encoder weights derived from Google Research's BERT-Tiny/Small (`https://huggingface.co/google/bert_uncased_L-4_H-128_A-2`), licensed under Apache License 2.0. |

---

## Bundled Fonts (SIL Open Font License 1.1)

Every bundled font directory includes the verbatim **SIL Open Font License Version 1.1** (`OFL.txt`):

- [`src/assets/fonts/OFL.txt`](./src/assets/fonts/OFL.txt)
- [`ios/Interleaf/Resources/Fonts/OFL.txt`](./ios/Interleaf/Resources/Fonts/OFL.txt)

| Font family | Path(s) | Copyright & Reserved Font Name(s) | License |
| --- | --- | --- | --- |
| **Helix Mono** | `src/assets/fonts/HelixMono-*.woff2`, `ios/Interleaf/Resources/Fonts/HelixMono-*.ttf` | Copyright 2020 The JetBrains Mono NL Project Authors (`https://github.com/JetBrains/JetBrainsMonoNL`). Helix Mono modifications copyright 2026 HelixDB. | SIL Open Font License 1.1 |
| **Literata** | `src/assets/fonts/Literata-*.woff2` | Copyright 2017 The Literata Project Authors (`https://github.com/googlefonts/literata`) | SIL Open Font License 1.1 |
| **Newsreader** | `src/assets/fonts/Newsreader-*.woff2`, `ios/Interleaf/Resources/Fonts/Newsreader-*.ttf` | Copyright 2020 The Newsreader Project Authors (`https://github.com/productiontype/Newsreader`) | SIL Open Font License 1.1 |
| **Puritan** | `src/assets/fonts/Puritan-*.woff2` | Copyright (c) 1999-2010 Ben Weiner (`ben@readingtype.org.uk`), with Reserved Font Name `Puritan` | SIL Open Font License 1.1 |
| **Source Sans 3** | `src/assets/fonts/SourceSans3-Variable.woff2`, `ios/Interleaf/Resources/Fonts/SourceSans3-Variable.ttf` | Copyright 2023 Adobe (`https://www.adobe.com/`), with Reserved Font Name `Source` | SIL Open Font License 1.1 |
