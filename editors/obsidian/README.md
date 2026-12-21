# Interleaf for Obsidian

Native-feeling Obsidian plugin for viewing, editing, and syncing `.leaf` Bible study annotation files, powered by the single-source Rust/WASM `interleaf` engine.

- **Reading view:** Canon Book/Chapter grid navigator plus a calm 3-tier Book → Chapter → Verse margin ledger with explicit `Highlight(s)`, `Note(s)`, and `Cross-reference(s)` sections, MarkdownRenderer note prose, clickable BibleHub Strong's links, quiet `#tags`, and inline `Verify` on AI-`proposed` items. Zero custom toolbars; actions sit inside Obsidian's native pane header and `...` pane menu.
- **Source mode (CodeMirror 6):** Mounted directly on Obsidian's built-in CodeMirror 6 editor with semantic `.leaf` syntax highlighting, live color washes on `mark <style> "phrase"`, inline diagnostics + `Fix`, smart `Enter` / `Tab` / `Shift+Tab` / soft-tab `Backspace` indentation, and live Rust IntelliSense.
- **Remote sync (`route.bible` / Interleaf DO):** Optional live sync against your personal `UserLeafDO` (`https://account.route.bible` or any self-hosted Interleaf Worker) via 1-click OAuth 2.1 + PKCE (`obsidian://interleaf-auth`) or an `sv2.*` Personal Access Token. Supports **Two-way live sync** (Hibernatable WebSocket + single-source Rust 3-way `mergeForSync`) and **Pull only (read mirror)** mode, plus `Pull .leaf from route.bible` and `Sync .leaf with route.bible` commands.
- **Markdown interop:** Renders ```` ```leaf ```` and ```` ```interleaf ```` blocks natively inside `.md` notes, plus commands/menus to create `.leaf` files, add annotations, format/order, and import/export Markdown.

## Build & install locally

```bash
cd editors/obsidian
bun run build
# Copy dist/{main.js,manifest.json,styles.css,interleaf_wasm.wasm}
# into <your-vault>/.obsidian/plugins/interleaf/
```
