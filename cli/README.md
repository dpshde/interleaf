# Interleaf CLI, Bubbletea TUI & Stdio MCP (`interleaf`)

Interleaf's single zero-CGo CLI, [Bubbletea](https://github.com/charmbracelet/bubbletea) TUI, and stdio MCP server — powered by Interleaf's embedded Rust WASM core (`interleaf-core` + `interleaf-import` via `wazero`).

Works **100% offline with local `.leaf` files** (`check`, `info`, `fmt`, `query`, `merge`, `import`, `export`, `sync`, `bench`, `mark`, `note`, `log`, `xref`, `verify`, `edit`, `passage`, `interleaf mcp` — no account required) and syncs seamlessly with any remote Interleaf server over `/v1/leaf` (`GET`/`PATCH`/`PUT`, `ETag`/`304`, `?q=` queries, and `interleaf-poke-v1` live WebSocket pokes).

## Install & Build

Prebuilt binary via **mise** (macOS / Linux, Sigstore OIDC-signed):

```bash
mise use -g packslip:dpshde/interleaf@latest
```

Via **Nix** or **jdix** (flake):

```bash
nix run github:dpshde/interleaf -- study.leaf
```

```bash
jdix run github:dpshde/interleaf -- study.leaf
```

Via **shell installer** (SHA-256 verified):

```bash
curl -fsSL https://raw.githubusercontent.com/dpshde/interleaf/main/scripts/install.sh | sh
```

Or build from source (`CGO_ENABLED=0`):

```bash
cd cli && CGO_ENABLED=0 go build -o interleaf ./cmd/interleaf
```

## Quick Start

### Local `.leaf` file (zero account required)

```bash
# Open an existing or new local .leaf file in the Interleaved Reader TUI
./interleaf study.leaf
./interleaf study.leaf isa 53:5
./interleaf ps 23

# Pull offline BSB text for any verse, range, or cross-chapter passage
./interleaf passage "Romans 8:28-30"
./interleaf passage isa 52:13-53:12
./interleaf verse jn 3:16 --plain

# Add annotations directly from your shell
./interleaf -f study.leaf mark ROM.8.28 gold "all things work together for good" --tag providence
./interleaf -f study.leaf note ROM.8.28 "Anchored in God's eternal purpose." --tag suffering
./interleaf -f study.leaf log GEN.1 GEN.2 --plan "Bible in a Year"
./interleaf -f study.leaf query "marks where ref in ROM.8"
./interleaf -f study.leaf read --md --wikilinks
```

### Remote `/v1/leaf` sync (optional)

```bash
# Browser OAuth 2.1 + PKCE S256 (ephemeral 127.0.0.1 callback)
./interleaf login

# Or save a Personal Access Token directly (headless / agents / CI)
./interleaf login --token sv2.<user>.<secret>

# Open live-synced remote TUI (receives wss://.../v1/leaf pokes)
./interleaf --remote

# Sync between local .leaf and remote /v1/leaf
./interleaf pull study.leaf
./interleaf push study.leaf --patch   # additive union merge
./interleaf push study.leaf           # full PUT with If-Match (pass --force for intentional large shrinks)
```

### Stdio MCP Server (local offline or remote)

```bash
# Serve any local .leaf file over MCP stdio (zero account required)
./interleaf -f study.leaf mcp

# Or serve your synced remote /v1/leaf study over MCP stdio
./interleaf --remote mcp
```

Exposes 7 tools (`leaf_summary`, `leaf_read`, `leaf_query`, `leaf_validate`, `leaf_propose`, `leaf_patch`, `leaf_put`), 3 resources (`leaf://me/study.leaf`, `leaf://me/study.json`, `leaf://me/study.md`), and 2 prompts (`study_passage`, `review_proposals`).

## Resolution Order

1. Explicit `-f / --file <path.leaf>`, positional `<path.leaf>`, or `INTERLEAF_FILE` → **Local** (offline)
2. Explicit `--remote`, `--token`, or `INTERLEAF_TOKEN` → **Remote** (`/v1/leaf`)
3. Local `study.leaf` (or single `*.leaf` file) in current directory → **Local**
4. Saved credentials in `$XDG_CONFIG_HOME/interleaf/config.json` → **Remote**
5. Fallback → **Local** `./study.leaf`

## TUI Keys

- `j` / `k` or `↑` / `↓`: step verse-by-verse (Scripture page) or entry-by-entry (Margin Leaf)
- `[` / `]` or `,` / `.`: turn to previous or next Bible chapter across all 66 books (offline BSB)
- `Tab` or `←` / `→`: switch focus between Printed Scripture (left) and Interleaved Margin Leaf (right)
- `/` or `p` or `Ctrl+K`: Sumi-capped Omnibox & Passage Pull — pull full BSB text for any verse or passage (`jn 3:16`, `rom 8:28-30`, `isa 52:13-53:12`, `ps 23`), copy text (`Ctrl+Y`), annotate directly (`Ctrl+N` note / `Ctrl+B` mark / `Ctrl+X` xref), search all 31,086 BSB verses, or run `.leaf` queries
- `V` or `J` / `K`: select a multi-verse passage span for notes, highlights, cross-references, or text copy
- `y`: pull & copy BSB text of the focused verse, selected verse range, or focused cross-reference target
- `Enter` / `Backspace`: follow cross-reference or `[[REF]]` wikilink / jump back in passage history
- `n` / `m` / `x` / `r`: multi-line Composer for any verse or passage (edit `Passage` to pull live BSB text for any reference; `Ctrl+Y` inserts verse text into Phrase/Note)
- `v`: stamp human verification on an AI-proposed artifact (preserves original `by ai:*` attribution)
- `d`: delete focused artifact (`y/N`)
- `f` or `1`–`7`: filter Margin Leaf (`All`, `Marks`, `Notes`, `Xrefs`, `Reads`, `Proposed`, `Chains`)
- `s`: cycle Matte Sumi Ink raw `.leaf` pane (`Split` → `Full` → `Hidden`)
- `e`: open in `$EDITOR` (reloads local file or commits remote `PUT /v1/leaf` with `If-Match`)
- `t` / `R`: toggle `Paper` ↔ `Ink` theme / manual refresh (`304 Not Modified` on remote)
- `?` / `q`: keyboard reference / quit
