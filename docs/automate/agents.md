---
title: "Agents & MCP"
seoTitle: "Interleaf (.leaf) MCP Server & AI Agent Skill — Safe Bible Study Proposals"
description: "Connect AI assistants to plain-text .leaf Bible notes via SKILL.md, hosted Streamable HTTP MCP (/mcp), offline stdio MCP (interleaf mcp), and PATCH /v1/leaf."
section: "Automate"
order: 14
---

# Agents & MCP

Agents read, propose, query, and validate `.leaf` files deterministically while the grammar keeps every AI or tool edit `proposed` until a human verifies it.

## 1. Install `SKILL.md`

```bash
mkdir -p ~/.agents/skills/interleaf && curl -fsSL https://raw.githubusercontent.com/dpshde/interleaf/main/skills/interleaf/SKILL.md -o ~/.agents/skills/interleaf/SKILL.md
```

Machine discovery: [`/.well-known/agent-skills/index.json`](/.well-known/agent-skills/index.json) · [`/llms.txt`](/llms.txt) · [`/docs/llms-full.txt`](/docs/llms-full.txt) · [`/SPEC.md`](/SPEC.md) · [`/openapi.json`](/openapi.json) · append `.md` to any `/docs/*` URL.

## 2. Connect MCP (Hosted HTTP or Local Stdio)

Both expose the same 7 tools (`leaf_summary`, `leaf_read`, `leaf_query`, `leaf_validate`, `leaf_propose`, `leaf_patch`, `leaf_put`), 3 resources (`leaf://me/study.{leaf,json,md}`), and 2 prompts (`study_passage`, `review_proposals`).

**Hosted Streamable HTTP (`https://account.route.bible/mcp`)** — auto-discovers OAuth 2.1 + PKCE via RFC 9728 `/.well-known/oauth-protected-resource` + stateless `POST /oauth/register`, or accepts a Bearer PAT:

```json
{
  "mcpServers": {
    "interleaf": {
      "url": "https://account.route.bible/mcp",
      "headers": { "Authorization": "Bearer sv2.<user>.<secret>" }
    }
  }
}
```

**Offline Local Stdio (`interleaf mcp`)** — zero account or network:

```json
{
  "mcpServers": {
    "interleaf-local": {
      "command": "interleaf",
      "args": ["-f", "/path/to/study.leaf", "mcp"]
    }
  }
}
```

## 3. Direct HTTP Proposals & Structured Edits (`/v1/leaf`)

Append proposals safely with a `leaf:propose` token (`PUT`, `human:*`, `verified`, and JSON `ops` are rejected with `403`; syntax errors return `422` diagnostics):

```bash
curl -X PATCH https://account.route.bible/v1/leaf \
  -H "Authorization: Bearer $INTERLEAF_PROPOSE_TOKEN" \
  -H "Content-Type: text/plain; charset=utf-8" \
  --data-binary $'by ai:study-assistant\n\n@ROM.8.1\n  xref -> ISA.53.5 [rel fulfills]\n'
```

Or apply line-preserving JSON `ops` with `leaf:write` (or `highlights:write` / `notes:write` / `schedules:write`):

```bash
curl -X PATCH https://account.route.bible/v1/leaf \
  -H "Authorization: Bearer $INTERLEAF_WRITE_TOKEN" \
  -H "Content-Type: application/json" \
  --data '{"ops":[{"op":"mark.set","refs":["ROM.8.1"],"style":"gold","tags":["#assurance"]}]}'
```

## 4. Validate-and-Repair Loop & Hard Rules

```bash
interleaf check study.leaf && interleaf fmt --write study.leaf
interleaf query study.leaf 'artifacts where trusted = false' --json
```

1. **Always attribute:** Add `[by ai:<model>]` to AI-authored lines, or `[via tool:<id>]` / `[via ai:<model>]` when placing/transcribing human words.
2. **Never self-verify:** Never write `verified human:<id>` (`E005`) or `status verified` (`E003`) without explicit human instruction.
3. **Never pre-fill unread `read` dates** or top-level `translation` (`W002`).

## 5. Open `.leaf` Datasets & Registry Manifest

- **Open `.leaf` Library (24 packs, 301,454 notes, 346,406 xrefs, 1,550 chains):** [GitHub (`dpshde/interleaf-library`)](https://github.com/dpshde/interleaf-library) · [Hugging Face Parquet (`dpshade22/open-bible-commentaries`)](https://huggingface.co/datasets/dpshade22/open-bible-commentaries) · [`/library/catalog.json`](https://interleaf.bible/library/catalog.json)
- **Official MCP Registry manifest:** [`server.json`](https://github.com/dpshde/interleaf/blob/main/server.json) (`io.github.dpshde/interleaf`) · **Context7 config:** [`context7.json`](https://github.com/dpshde/interleaf/blob/main/context7.json)
