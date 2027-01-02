/**
 * Single-source-of-truth contract constants shared across:
 *   - Cloudflare Worker runtime (`worker/library-api.ts`, `worker/mcp.ts`, `worker/mcp-public.ts`)
 *   - OpenAPI 3.1.0 builder (`scripts/openapi-spec.mjs`)
 *   - Lockstep package sync (`scripts/sync-packages.mjs`)
 *   - Build-time & runtime zero-drift proofs (`scripts/check-agentic.mjs`, `scripts/verify-user-leaf.ts`)
 *
 * Pure zero-import ESM so it runs identically in Cloudflare Workers (`workerd`), Vite, Bun, and Node.
 */

export const API_VERSION = "0.20.5";

/**
 * Single-source pinned 40-char commit SHA for `dpshde/interleaf-library`.
 * Shared between `containers/library-ql/Dockerfile` and `scripts/sync-ql-shards.mjs`
 * and mechanically enforced by `scripts/verify-v11n.ts` Section 5f-8.
 */
export const INTERLEAF_LIBRARY_COMMIT_SHA = "405dacf52501b1de8b2418f45b9fc450bfdd556b";

export const LIBRARY_CATEGORIES = [
  "commentaries",
  "church-fathers",
  "creeds",
  "study-notes",
  "xrefs",
];

export const LIBRARY_PASSAGE_TARGETS = [
  "artifacts",
  "notes",
  "xrefs",
  "chains",
  "marks",
  "reads",
];

export const LIBRARY_API_LIMITS = {
  maxQueryLength: 512,
  maxPostBodyBytes: 98_304,
  maxChaptersPerQuery: 12,
  maxPackFilesPerQuery: 12,
  maxPackIdsPerQuery: 24,
  maxRawBytesEvaluated: 8 * 1024 * 1024,
  maxLimit: 500,
  defaultLimit: 100,
  maxLexiconLimit: 100,
  defaultLexiconLimit: 25,
  maxInterlinearVerses: 176,
  getRateLimitPerMinute: 60,
  postRateLimitPerMinute: 20,
};

export const LIBRARY_CORS = {
  allowOrigin: "*",
  allowMethods: "GET, HEAD, OPTIONS",
  allowHeaders: "Content-Type, Accept, X-Interleaf-Source",
  maxAge: "86400",
};

export const PUBLIC_MCP_TOOL_NAMES = [
  "library_catalog",
  "library_passage",
  "library_query",
  "lexicon_lookup",
  "interlinear_passage",
  "leaf_validate",
];

export const PRIVATE_MCP_TOOL_NAMES = [
  "leaf_summary",
  "leaf_read",
  "leaf_query",
  "library_query",
  "leaf_validate",
  "leaf_propose",
  "leaf_patch",
  "leaf_put",
];
