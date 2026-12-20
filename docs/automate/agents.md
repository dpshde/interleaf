---
title: "Agents & MCP"
description: "Connect AI assistants via Interleaf's hosted Streamable HTTP MCP server (/mcp), offline local stdio MCP (leaf mcp), OpenAPI 3.1 (/openapi.json), and SKILL.md."
section: "Automate"
order: 13
---

# Agents & MCP

Interleaf supports coding agents and Bible study assistants cleanly without weakening human ownership. Agents can read, draft, query, and validate `.leaf` files deterministically while the grammar guarantees every AI contribution remains `proposed` until a human verifies it.

## Install the Agent Skill

Install the official [Interleaf Agent Skill](/skills/interleaf/SKILL.md) into your global `~/.agents/skills/` directory so Claude Code, Codex, Antigravity, and other agents follow v0.1 syntax and strict blame rules on the first try:

```bash
mkdir -p ~/.agents/skills/interleaf && curl -fsSL https://raw.githubusercontent.com/dpshde/interleaf/main/skills/interleaf/SKILL.md -o ~/.agents/skills/interleaf/SKILL.md
```

Automated discovery clients can also fetch the RFC / `agentskills.io` 0.2.0 manifest with a verified SHA-256 digest at [`/.well-known/agent-skills/index.json`](/.well-known/agent-skills/index.json).

## Reading These Docs as an Agent

Every page in Interleaf Docs is published in clean, token-efficient Markdown alongside HTML:

- **Append `.md`** to any docs URL (for example, [`/docs/query/queries.md`](/docs/query/queries.md)) or send an `Accept: text/markdown` HTTP header to receive the raw Markdown mirror.
- **Full documentation in one file:** Fetch [`/docs/llms-full.txt`](/docs/llms-full.txt) for every documentation page concatenated with canonical URLs, or [`/llms.txt`](/llms.txt) for the curated site index.
- **Structured search endpoint:** Query `/docs/search.json?q=<terms>` to get ranked matching sections with both HTML and `.md` URLs.
- **Formal specification & vectors:** Read [`/SPEC.md`](/SPEC.md) and [`/vectors/v0.1.json`](/vectors/v0.1.json) directly.

## The Validate-and-Repair Loop

Because `leaf check` catches invalid chapter/verse bounds (`E004`), stray trailing tokens (`E018`), invalid queries (`E016`), and forged AI verification (`E003`, `E005`) offline in milliseconds, agents should always run a tight validate-and-repair loop before delivering edits:

```bash
# 1. Draft proposed annotations tagged [by ai:<model>]
# 2. Validate strictly against v0.1 grammar and 1,189-chapter bounds
leaf check study.leaf

# 3. Inspect newly proposed AI items as JSON
leaf query study.leaf 'artifacts where by = ai:* and verified = none' --json

# 4. Format canonically (idempotent)
leaf fmt --write study.leaf
```

## Hosted Streamable HTTP MCP (`/mcp`)

Interleaf exposes a stateless Streamable HTTP [Model Context Protocol](https://modelcontextprotocol.io/) endpoint at:

```text
https://account.route.bible/mcp
```

Unauthenticated requests return `401` with an RFC 9728 `WWW-Authenticate` header pointing to `/.well-known/oauth-protected-resource`. Clients supporting MCP OAuth 2.1 + PKCE (Claude Desktop, Claude Code, Cursor, ChatGPT, MCP Inspector) discover the authorization server automatically and register statelessly via `POST /oauth/register`—no developer portal or client secret required.

You can also pass a scoped Personal Access Token (`Authorization: Bearer sv2.<user>.<secret>`) minted via `POST /api/me/grants` with `["leaf:read", "leaf:propose"]`:

```json
{
  "mcpServers": {
    "interleaf": {
      "url": "https://account.route.bible/mcp",
      "headers": {
        "Authorization": "Bearer sv2.<user>.<secret>"
      }
    }
  }
}
```

## Offline / Local Stdio MCP (`leaf mcp`)

No account or server is required to give a local agent MCP access to your `.leaf` study file. The Go `leaf` CLI embeds an identical zero-dependency stdio MCP server that runs directly against any local `.leaf` file (or against a remote `/v1/leaf` server when `--remote` is passed):

```json
{
  "mcpServers": {
    "interleaf-local": {
      "command": "leaf",
      "args": ["-f", "/path/to/study.leaf", "mcp"]
    }
  }
}
```

### Tools, Resources, and Prompts

Both hosted `/mcp` and local `leaf mcp` expose the same surface:

- **Tools (7):** `leaf_summary`, `leaf_read` (raw `.leaf`, canonical, JSON AST, Markdown, or `ref`-scoped), `leaf_query` (Part II queries), `leaf_validate` (offline diagnostics `E001`–`E019` without saving), `leaf_propose` (additive `ai:*`/`source:*` proposals only; refuses `human:*` or `verified` stamps even with `leaf:write`), `leaf_patch` (additive union merge, requires `leaf:write`), and `leaf_put` (full document replace with `If-Match` ETag concurrency, requires `leaf:write`).
- **Resources (3):** `leaf://me/study.leaf`, `leaf://me/study.json`, `leaf://me/study.md`.
- **Prompts (2):** `study_passage` (inspect existing artifacts for a passage before proposing), `review_proposals` (list unverified AI proposals awaiting human verification).

## OpenAPI 3.1 Specification (`/openapi.json`)

The full machine-readable OpenAPI 3.1.0 schema covering `/v1/leaf`, `/mcp`, `/api/me/grants`, RFC 8414/9728 metadata, and stateless `/oauth/register` is served at [`/openapi.json`](/openapi.json) (and `/docs/openapi.json`) bound to the active origin with open CORS (`*`).

## Hosted `.leaf` API for Remote Agents (`/v1/leaf`)

When an AI study assistant does not have local disk access, connect it with a **`leaf:propose`** token (Personal Access Token or OAuth 2.1 + PKCE):

- **Query without downloading the full archive:** `GET /v1/leaf?q=notes%20where%20ref%20in%20ROM.8` returns only matching JSON artifacts plus an `ETag: "<rev>"`.
- **Propose artifacts safely:** `PATCH /v1/leaf` (`Content-Type: text/plain`) merges a `.leaf` fragment into the user's file without deleting or modifying existing human study:

```bash
curl -X PATCH https://account.route.bible/v1/leaf \
  -H "Authorization: Bearer $INTERLEAF_PROPOSE_TOKEN" \
  -H "Content-Type: text/plain; charset=utf-8" \
  -H "Idempotency-Key: rom8-xref-1" \
  --data-binary $'by ai:study-assistant\n\n@ROM.8.1\n  xref -> ISA.53.5 [rel fulfills]\n'
```

Tokens scoped to `leaf:propose` are structurally enforced by the server: `PUT /v1/leaf`, JSON structured edits, `by human:*` statements, and `verified human:*` stamps are rejected (`403`), and syntax or verse-bound errors return `422` with structured `diagnostics` for automated repair.

### Structured Edits Without Client-Side `.leaf` Serialization (`PATCH /v1/leaf`, `application/json`)

Thin HTTP clients and third-party apps with `leaf:write` (or granular `highlights:write`, `notes:write`, `schedules:write`) can update or delete highlights, notes, reads, and cross-references in one round-trip without re-implementing a `.leaf` serializer or shipping WASM:

```bash
curl -X PATCH https://account.route.bible/v1/leaf \
  -H "Authorization: Bearer $INTERLEAF_WRITE_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: rom8-mark-1" \
  --data '{"ops":[{"op":"mark.set","refs":["ROM.8.1"],"style":"gold","tags":["#assurance"]},{"op":"note.set","ref":"ROM.8.1","text":"Forensic acquittal in Christ."}]}'
```

The server executes `ops` through Interleaf's line-preserving Rust core—preserving `#` comments, original `@REF` block order, and unverified/AI/capture proposals—and returns the updated `ETag` with `X-Leaf-Strategy: ops`. Full schema: [`/openapi.json`](/openapi.json).

## Non-Negotiable Agent Rules

1. **Always attribute AI and tool lines:** When adding suggestions into a human-owned file (`by human:<id>`), attach `[by ai:<model>]` (or `[by tool:<id>]`) to every newly generated `mark`, `xref`, `note`, `chain`, or `rule`. When transcribing or placing the human's own words, keep `by human:<id>` and attach `[via tool:<id>]` or `[via ai:<model>]`.
2. **Never self-verify:** Never write `verified human:<id>` unless the human explicitly told you to verify a specific artifact, and never write `status verified` on an unverified `ai:*`/`tool:*` actor or mediator (`E003`).
3. **Never fabricate unread `read` entries:** `read` statements record completed reading touches only—never pre-populate future schedule dates.
4. **Never lock a file to one translation:** Omit top-level `translation` (`W002`); use local `[tr <CODE>]` only on phrase-quoted marks or reads where translation wording matters.
