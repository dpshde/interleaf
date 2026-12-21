# Interleaf for VS Code

Lightweight language support for `.leaf` plain-text Bible study files, backed directly by the single-source Rust/WASM `interleaf` engine:

- TextMate syntax highlighting (`editors/interleaf.tmLanguage.json`)
- Live diagnostics (`E001`–`E019`, `W001`–`W007`)
- Context-aware IntelliSense (`completeLeaf`)
- Canonical formatting & format-on-save (`Interleaf: Format Document`)
- Hover reference labels and verse counts (`v11n: eng`, 85 books)

## Format on save

```json
{
  "[interleaf]": {
    "editor.formatOnSave": true
  },
  "interleaf.actor": "human:dylan"
}
```

## Build & package

```bash
cd editors/vscode
bun run build
bun run package   # produces interleaf-vscode-<version>.vsix
```
