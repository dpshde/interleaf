/**
 * Typed re-export of the single-source-of-truth OpenAPI 3.1.0 spec builder.
 * Shared with `scripts/sync-agentic.mjs` so dynamic `GET /openapi.json` and
 * static `public/openapi.json` never drift.
 */
export { buildOpenApiSpec } from "../scripts/openapi-spec.mjs";
