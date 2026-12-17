# Interleaf Go CLI & Bubbletea TUI (`leaf`)

Zero-CGo Go CLI and [Bubbletea](https://github.com/charmbracelet/bubbletea) TUI for `.leaf` study files.

Works **100% offline with local `.leaf` files** (no account required) and syncs seamlessly with any remote Interleaf server over the minimal `/v1/leaf` API (`GET`/`PATCH`/`PUT`, `ETag`/`304`, `?q=` queries, and `interleaf-poke-v1` live WebSocket pokes).

## Build & Install

```bash
cd cli
CGO_ENABLED=0 go build -o leaf ./cmd/leaf
```

## Quick Start

### Local `.leaf` file (zero account required)

```bash
# Open an existing or new local .leaf file in the Bubbletea TUI
./leaf study.leaf

# Add annotations directly from your shell
./leaf -f study.leaf mark ROM.8.28 gold "all things work together for good" --tag providence
./leaf -f study.leaf note ROM.8.28 "Anchored in God's eternal purpose." --tag suffering
./leaf -f study.leaf log GEN.1 GEN.2 --plan "Bible in a Year"
./leaf -f study.leaf query "marks where ref in ROM.8"
./leaf -f study.leaf read --md --wikilinks
```

### Remote `/v1/leaf` sync (optional)

```bash
# Browser OAuth 2.1 + PKCE S256 (ephemeral 127.0.0.1 callback)
./leaf login

# Or save a Personal Access Token directly (headless / agents / CI)
./leaf login --token sv2.<user>.<secret>

# Open live-synced remote TUI (receives wss://.../v1/leaf pokes)
./leaf --remote

# Sync between local .leaf and remote /v1/leaf
./leaf pull study.leaf
./leaf push study.leaf --patch   # additive union merge
./leaf push study.leaf           # full PUT with If-Match
```

### Stdio MCP Server (local offline or remote)

```bash
# Serve any local .leaf file over MCP stdio (zero account required)
./leaf -f study.leaf mcp

# Or serve your synced remote /v1/leaf study over MCP stdio
./leaf --remote mcp
```

Exposes 7 tools (`leaf_summary`, `leaf_read`, `leaf_query`, `leaf_validate`, `leaf_propose`, `leaf_patch`, `leaf_put`), 3 resources (`leaf://me/study.leaf`, `leaf://me/study.json`, `leaf://me/study.md`), and 2 prompts (`study_passage`, `review_proposals`).

## Resolution Order

1. Explicit `-f / --file <path.leaf>`, positional `<path.leaf>`, or `INTERLEAF_FILE` → **Local** (offline)
2. Explicit `--remote`, `--token`, or `INTERLEAF_TOKEN` → **Remote** (`/v1/leaf`)
3. Local `study.leaf` (or single `*.leaf` file) in current directory → **Local**
4. Saved credentials in `$XDG_CONFIG_HOME/interleaf/config.json` → **Remote**
5. Fallback → **Local** `./study.leaf`

## TUI Keys

- `1`–`8` / `Tab`: switch views (`All`, `Marks`, `Notes`, `Xrefs`, `Reads`, `Proposed`, `Chains`, `Source`)
- `/`: instant filter or Part II query (`notes where ref in ROM.8 and status = proposed`)
- `n` / `m` / `r`: quick-add margin note, highlight, or chapter read
- `v`: stamp human verification on an AI-proposed artifact (preserves original `by ai:*` attribution)
- `d`: delete focused artifact (`y/N`)
- `e`: open in `$EDITOR` (reloads local file or commits remote `PUT /v1/leaf` with `If-Match`)
- `s`: toggle syntax-highlighted raw `.leaf` source view
- `R`: manual refresh (`304 Not Modified` on remote)
- `?` / `q`: help / quit
