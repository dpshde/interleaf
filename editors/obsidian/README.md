# Interleaf for Obsidian

View, navigate, edit, and optionally sync `.leaf` Bible study annotation files in Obsidian, powered by the single-source Rust/WASM [`interleaf`](https://interleaf.bible) engine.

Interleaf is an **offline-first annotation viewer and editor** (not a Bible text reader). Your highlights, margin notes, cross-references, chains, smart rules, and reading logs live as plain-text `.leaf` files right inside your vault.

## Features

- **Canon Reading View:** Collapsible Book/Chapter grid picker (Old Testament, New Testament, Deuterocanon) and a calm 3-tier Book -> Chapter -> Verse margin ledger with explicit `Highlight(s)`, `Note(s)`, and `Cross-reference(s)` sections, native Obsidian Markdown prose rendering, clickable Strong's links (`G2631`, `H2617`), quiet `#tags` wired into Obsidian tag search, and one-click `Verify` on AI-`proposed` entries.
- **Native CodeMirror 6 Source Mode:** Mounted directly on Obsidian's built-in CodeMirror 6 editor with viewport-windowed `.leaf` syntax highlighting, translucent color washes on `mark <style> "phrase"`, inline diagnostics + `Fix` actions, smart `Enter` / `Tab` / `Shift+Tab` / soft-tab `Backspace` indentation, and live Rust IntelliSense.
- **Markdown Code Blocks:** Renders ```` ```leaf ```` and ```` ```interleaf ```` fenced blocks directly inside `.md` notes.
- **Open `.leaf` Library Compatible:** Drop any per-book or full-work `.leaf` file from [`dpshde/interleaf-library`](https://github.com/dpshde/interleaf-library) (24 validated packs including Matthew Henry, Calvin, Spurgeon's *Treasury of David*, Aquinas *Catena Aurea*, historic creeds, and 66-book TSK cross-references) into your vault to browse it natively in Canon Reading View alongside your notes.
- **Optional Remote Sync (`route.bible` / self-hosted Interleaf Worker):** Opt-in live sync against your personal Interleaf `UserLeafDO` via OAuth 2.1 + PKCE (`obsidian://interleaf-auth`) or a Personal Access Token (`sv2.*`). Supports **Two-way live sync** (WebSocket wakeups + deterministic Rust 3-way `mergeForSync`) and **Pull only (read mirror)** mode.

## Commands

- **Create new .leaf file** — Creates a new `.leaf` file in the current folder and opens it in Source mode.
- **Toggle .leaf Reading view / Source mode** — Switches the active `.leaf` pane between Reading view and Source mode.
- **Format active .leaf file** — Canonicalizes and orders the active `.leaf` document via the Rust formatter.
- **Pull .leaf from route.bible** — Fetches the latest remote revision into your configured vault path.
- **Sync .leaf with route.bible** — Runs a full pull + 3-way merge + push sync.

## Network & Privacy Disclosure

- **Offline by default:** Core `.leaf` viewing, editing, formatting, linting, and IntelliSense run 100% locally via the bundled WebAssembly engine with zero network calls.
- **Optional remote sync (opt-in only):** No network requests are made unless you explicitly sign in or paste a token under **Settings -> Interleaf -> Remote sync**. When enabled, the plugin communicates only with your configured origin (default `https://account.route.bible`, or any self-hosted Interleaf Worker URL you enter) to authenticate and sync your `.leaf` file.
- **External Strong's links:** Clicking a Strong's concordance code (`G####` / `H####`) in Reading view opens its lexicon page on `https://biblehub.com` in your browser.
- **Zero telemetry or ads:** This plugin collects no analytics, telemetry, or usage metrics, and displays no ads.

## Install

### Community Plugins / BRAT
Install **Interleaf** from Obsidian's Community Plugins directory (or add `dpshde/obsidian-interleaf` in BRAT).

### Build from source

Source lives in [`dpshde/interleaf`](https://github.com/dpshde/interleaf/tree/main/editors/obsidian) and is mirrored cleanly to [`dpshde/obsidian-interleaf`](https://github.com/dpshde/obsidian-interleaf) on each release:

```bash
bun install
bun run build
# Copy dist/{main.js,manifest.json,styles.css}
# into <your-vault>/.obsidian/plugins/interleaf/
```

## License

MIT — see [`LICENSE`](./LICENSE).
