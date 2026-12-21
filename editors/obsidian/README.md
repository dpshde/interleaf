# Interleaf for Obsidian

Thin Obsidian plugin backed by the single-source Rust/WASM `interleaf` engine and `interleaf-embed` (`<interleaf-passage>`):

- Open `.leaf` files directly in Obsidian with Preview / Raw toggle, canonical formatting, and inline diagnostics.
- Render ```` ```interleaf ```` and ```` ```leaf ```` fenced blocks inside any Markdown note via `<interleaf-passage>` with zero duplicate `.wasm` bundles.

## Build & install locally

```bash
cd editors/obsidian
bun run build
# Copy dist/ into <your-vault>/.obsidian/plugins/interleaf/
```
