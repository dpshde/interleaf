# ADR 0001: Sub-100ms Docs Delivery, In-Memory Routing, and Motion Contract

- **Status:** Accepted
- **Date:** 2026-12-17
- **Commit:** `28822c2`
- **Scope:** `worker/index.ts`, `cloudflare.config.ts`, `scripts/build-docs.mjs`, `scripts/docs-assets.mjs`, `scripts/sync-pwa.mjs`, `scripts/check-agentic.mjs`

## Context

Interleaf publishes its documentation at `/docs` as static HTML generated from `docs/**/*.md`, alongside Markdown mirrors (`.md` and `Accept: text/markdown` content negotiation), `/docs/llms-full.txt`, and `/docs/search.json`.

Before this change, live measurements against `https://interleaf.dpshade.workers.dev/docs` showed response and navigation times well above 100ms, paired with abrupt UI transitions:

1. **Trailing-slash `307` double round-trip:** Links across the sidebar, pagination, and top nav targeted `/docs` and `/docs/<slug>` without a trailing slash, while `cloudflare.config.ts` used `htmlHandling: "auto-trailing-slash"`. Forwarding the slashless request directly to `env.ASSETS.fetch(request)` returned `307 Temporary Redirect` to `/docs/<slug>/` (`178ms` redirect + `171ms` HTML cold; `40ms` + `49ms` on warm HTTP/2 before subresources).
2. **Full-page MPA reload and forced revalidation:** Every doc click tore down the document, lost sidebar scroll position, and revalidated `/docs/docs.css` and `/docs/docs.js` against Cloudflare Assets' default `cache-control: public, max-age=0, must-revalidate` (`~65ms` per asset on warm HTTP/2). Static docs assets also woke the Worker unnecessarily because `runWorkerFirst: ["/*"]` did not exclude them.
3. **Render-blocking external stylesheet on cold load:** `<link rel="stylesheet" href="/docs/docs.css">` added a blocking RTT (`+117ms` cold) before first paint.
4. **Lazy search index and per-keystroke normalization:** `docs.js` fetched `/docs/search.json` only after opening `⌘K`, and ran `.toLowerCase()` across all 130 sections on every keystroke.
5. **Network-first Service Worker for docs:** `sw.js` used network-first for all `navigate` requests, adding a full network RTT on repeat visits to `/docs`.
6. **Abrupt UI transitions and scroll-spy reflows:** The `⌘K` `<dialog>`, `.mobile-menu`, and `.copy-code` icons toggled via `display: none`, page changes flashed without continuity, and the scroll listener read `el.offsetTop` synchronously on every scroll event.

## Decision

Keep `/docs` as zero-dependency static HTML with full agent/no-JS parity, and layer five changes to bring both edge delivery and client interactions under `<= 100ms`:

1. **Direct edge resolution and cache headers:**
   - In `worker/index.ts`, rewrite clean read requests for `/docs` and `/docs/<slug>` (no extension, no trailing slash) to `${pathname}/` before calling `env.ASSETS.fetch`, returning `200 OK` directly with zero `307` redirect while keeping `Accept: text/markdown` negotiation intact.
   - Set `Cache-Control: public, max-age=60, s-maxage=3600, stale-while-revalidate=86400` on `/docs` HTML responses and `public, max-age=300, stale-while-revalidate=86400` on `/docs/search.json`.
   - Exclude `/docs/docs.css`, `/docs/docs.js`, `/docs/pages.json`, `/docs/llms-full.txt`, and `/docs/**/*.md` from `runWorkerFirst` in `cloudflare.config.ts` so Cloudflare serves them directly from edge assets without invoking the Worker.
   - Use stale-while-revalidate in `public/sw.js` for `/docs` and `/docs/*` navigations while keeping `/` (Reader) network-first.

2. **Single-RTT cold first paint via inlined minified CSS:**
   - Minify `DOCS_CSS` in `scripts/build-docs.mjs` (stripping comments and redundant whitespace without altering descendant selectors or `calc()`) and inline it in `<style id="docs-inline-css">`.
   - Keep emitting `/docs/docs.css` and reference it with `<link rel="prefetch" href="/docs/docs.css" as="style">` so external checks and consumers remain valid with zero render-blocking RTT and zero unused-preload console warnings. Total cold HTML payload stays ~10.2 KB brotli (within the first TCP congestion window).

3. **Preloaded single-bundle soft router (`/docs/pages.json`):**
   - Emit `/docs/pages.json` (~33.4 KB brotli across 16 pages) containing pre-rendered article HTML, headings, metadata, and prev/next pointers.
   - Warm `/docs/pages.json` and `/docs/search.json` immediately on `docs.js` init (after HTML parse). Pre-normalize search fields (`page`, `heading`, `text`) once on load.
   - Intercept internal `/docs/*` clicks and `popstate` synchronously from memory: swap `<article>`, pager, metadata, footer links, and sidebar state via `history.pushState`, reset scroll with `behavior: "instant"` on cross-page transitions, and fall back cleanly to standard navigation if a slug is missing or fetch fails.
   - Retain `<script type="speculationrules">` prefetching for `/` and `/docs/*` for new tabs, middle-clicks, and hard navigations.

4. **Swift, GPU-composited motion discipline (`DESIGN.md` §6):**
   - Use `cubic-bezier(0.16, 1, 0.3, 1)` (fast initial velocity, crisp paper-fold settle) across `75ms–150ms` durations and animate composited properties only (`transform`, `opacity`) plus CSS grid-row accordion (`0fr -> 1fr`) on the active sidebar `.branch-wrap`.
   - Cover directional article enter (`doc-anim-fwd` / `doc-anim-back`, `135ms`, `6px` travel), `⌘K` `<dialog>` open/close (`125ms` / `90ms`), mobile menu sheet (`150ms`), `.copy-code` SVG crossfade (`120ms`), and tactile `:active` compression.
   - Cache heading offsets on swap/resize and throttle scroll-spy via `requestAnimationFrame`, driving a `2px` Vermilion `.branch-rail` indicator along the sidebar tree spine via `translate3d`/`scaleY`.
   - Disable animations and transitions cleanly under `@media (prefers-reduced-motion: reduce)` and `matchMedia("(prefers-reduced-motion: reduce)")`.

5. **Automated verification:**
   - Assert `/docs/pages.json` integrity in `scripts/check-agentic.mjs`.

## Alternatives Considered

- **Pure MPA with Speculation Rules only:** Leaves Safari and Firefox on full-page reloads, still loses sidebar scroll position, and cannot guarantee `<= 100ms` on unhovered links or cold clicks.
- **Per-page JSON fragments instead of a single `pages.json`:** Avoids fetching unread pages upfront, but adds a network RTT on any click before hover prefetch completes. At 16 pages (~33.4 KB brotli total), a single preloaded bundle eliminates click latency entirely at negligible bandwidth cost.
- **Full client-side docs framework (SPA):** Adds runtime/build dependencies, increases JS parse time, and risks degrading no-JS HTML and agent readability.

## Consequences

### Measured Outcomes
- **Live edge TTFB (warm HTTP/2, `interleaf.dpshade.workers.dev`):**
  - `GET /docs`: `200 OK` (no `307`), ~73ms server TTFB
  - `GET /docs/quickstart`: `200 OK` (no `307`), `67.8ms` TTFB (`77.2ms` total)
  - `GET /docs/pages.json`: `200 OK`, `73.3ms` TTFB
  - `GET /docs/docs.js`: `200 OK`, `76.6ms` TTFB
  - `Accept: text/markdown` on `/docs/quickstart`: `200 OK` (`text/markdown; charset=utf-8`)
- **Client interaction latency (headless Chromium, `1440×900` and `390×844`):**
  - Docs-to-docs soft navigation (click to first paint frame): `8.9ms–12.8ms` (`17.8ms–33.7ms` through 2nd `rAF`)
  - `⌘K` search keystroke filter: `4.1ms`; `Enter` jump to section: `27ms`
  - Zero console errors and zero horizontal overflow on mobile (`scrollWidth === 390`).

### Trade-offs & Revisit Triggers
- Inlining minified CSS adds ~5.7 KB brotli to each standalone HTML file. Because subsequent in-docs navigation swaps from `pages.json` without re-fetching HTML, this cost is paid once on entry in exchange for single-RTT cold first paint.
- **Revisit trigger:** If the docs corpus grows past ~80–100 pages (or `/docs/pages.json` exceeds ~150 KB brotli), split `pages.json` into per-section bundles or per-page JSON prefetched on `pointerenter`/`focus` while keeping the same router and motion contract.
