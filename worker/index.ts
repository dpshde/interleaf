import rootPkg from "../package.json";
import {
  emailDeliveryConfigured,
  googleOAuthConfigured,
  handleAuthAndOAuth,
  pruneAuthDirectory,
  verifyBearerOrCookie,
  type AuthEnv,
} from "./auth/auth";
import {
  clearSessionCookieHeaders,
  cookieWriteOriginError,
  corsHeadersFor,
  extractTokenFromRequest,
  isLegacyVaultHost,
  isRouteBibleAccountHost,
  parseEmailIngestToken,
  parseLiveShareToken,
  withRequestCors,
} from "./auth/clients";
import type { D1DatabaseLike, DurableObjectNamespaceLike as AuthDONamespace } from "./auth/types";
import { PRESETS } from "../src/core/presets";
import { BloodQlDO } from "./blood-ql-do";
import { handlePublicLibraryApiRoute, type RateLimitBindingLike } from "./library-api";
import { handleMcpRequest } from "./mcp";
import { handlePublicMcpRequest } from "./mcp-public";
import { buildOpenApiSpec } from "./openapi";
import { UserLeafDO } from "./user-leaf";
import { humanRefLabelWasm } from "./wasm";
import { handleYouVersionApi } from "./youversion";

export { BloodQlDO, UserLeafDO };

interface AssetsBinding {
  fetch(request: Request | string): Promise<Response>;
}

interface R2ObjectLike {
  body?: ReadableStream | null;
  size: number;
  httpEtag?: string;
}

interface R2BucketLike {
  get(key: string): Promise<R2ObjectLike | null>;
  head(key: string): Promise<R2ObjectLike | null>;
}

interface Env {
  ASSETS: AssetsBinding;
  USER_LEAFS?: AuthDONamespace;
  /** Optional Durable Object managing the persistent in-memory Blood 0.0.27 QL container. */
  BLOOD_QL_DO?: AuthDONamespace;
  DB?: D1DatabaseLike;
  /** Optional R2 bucket hosting Ad-Hoc signed iOS OTA artifacts at `/ios/*`. */
  OTA_BUCKET?: R2BucketLike;
  /** Optional R2 bucket hosting pre-compressed (Brotli-11 / Gzip-9) open `.leaf` study library at `/library/*`. */
  LIBRARY_BUCKET?: R2BucketLike;
  /** Native Cloudflare Workers Rate Limiting binding for public `/v1/library/*` GET misses (60/min/IP). */
  LIBRARY_GET_RL?: RateLimitBindingLike;
  /** Native Cloudflare Workers Rate Limiting binding for public `POST /mcp/public` (20/min/IP). */
  LIBRARY_POST_RL?: RateLimitBindingLike;
  /** Optional Service Binding to `route-bible` for legacy `/v2/circles*` & `/v2/profile*` transition forwarding. */
  ROUTE_BIBLE?: AssetsBinding;
  /** Optional inbound Email Routing domain (`INTERLEAF_CAPTURE_EMAIL_DOMAIN`, e.g. apex domain) for Email-to-.leaf address formatting. */
  EMAIL_INGEST_DOMAIN?: string;
  /** Optional public SSH gateway hostname (`INTERLEAF_SSH_HOST`, e.g. `leaf.example.com`) for copyable `ssh` commands. */
  SSH_HOST?: string;
  /** Optional shared secret authenticating the stateless `interleaf ssh-serve` gateway against `/auth/handoff/redeem-ssh` & `/auth/ssh/lookup`. */
  SSH_GATEWAY_SECRET?: string;
  APPLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  RESEND_API_KEY?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GITHUB_APP_SLUG?: string;
  YOUVERSION_APP_KEY?: string;
  YOUVERSION_API_HOST?: string;
  BACKUP_ENCRYPTION_KEY?: string;
}

interface GitHubOAuthResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  refresh_token_expires_in?: number;
  token_type?: string;
  scope?: string;
  error?: string;
  error_description?: string;
}

function noStoreJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      Pragma: "no-cache",
    },
  });
}

function isSameOriginPost(request: Request, url: URL): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  return origin === url.origin;
}

async function handleGitHubApi(request: Request, url: URL, env: Env): Promise<Response> {
  if (url.pathname === "/api/github/config" && request.method === "GET") {
    const oauthEnabled = Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET);
    return noStoreJson({
      oauthEnabled,
      clientId: oauthEnabled ? env.GITHUB_CLIENT_ID ?? null : null,
      appSlug: oauthEnabled ? env.GITHUB_APP_SLUG ?? null : null,
    });
  }

  if (request.method !== "POST") {
    return noStoreJson({ error: "Method not allowed." }, 405);
  }
  if (!isSameOriginPost(request, url)) {
    return noStoreJson({ error: "Cross-origin OAuth exchange is not allowed." }, 403);
  }
  if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
    return noStoreJson(
      { error: "GitHub App OAuth is not configured on this server. Connect with a fine-grained GitHub token instead." },
      503,
    );
  }

  let payload: Record<string, unknown>;
  try {
    payload = (await request.json()) as Record<string, unknown>;
  } catch {
    return noStoreJson({ error: "Invalid JSON request body." }, 400);
  }

  const form = new URLSearchParams();
  form.set("client_id", env.GITHUB_CLIENT_ID);
  form.set("client_secret", env.GITHUB_CLIENT_SECRET);

  if (url.pathname === "/api/github/oauth/exchange") {
    const code = typeof payload.code === "string" ? payload.code.trim() : "";
    if (!code) {
      return noStoreJson({ error: "Missing OAuth authorization code." }, 400);
    }
    form.set("code", code);
    if (typeof payload.redirectUri === "string" && payload.redirectUri.startsWith(url.origin)) {
      form.set("redirect_uri", payload.redirectUri);
    }
  } else if (url.pathname === "/api/github/oauth/refresh") {
    const refreshToken = typeof payload.refreshToken === "string" ? payload.refreshToken.trim() : "";
    if (!refreshToken) {
      return noStoreJson({ error: "Missing refresh token." }, 400);
    }
    form.set("grant_type", "refresh_token");
    form.set("refresh_token", refreshToken);
  } else {
    return noStoreJson({ error: "Unknown GitHub auth endpoint." }, 404);
  }

  let ghRes: Response;
  try {
    ghRes = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "Interleaf-Sync",
      },
      body: form.toString(),
    });
  } catch {
    return noStoreJson({ error: "Could not reach GitHub to complete sign-in. Check your connection and retry." }, 502);
  }

  let data: GitHubOAuthResponse;
  try {
    data = (await ghRes.json()) as GitHubOAuthResponse;
  } catch {
    return noStoreJson({ error: "GitHub returned an unexpected response during sign-in." }, 502);
  }

  if (!ghRes.ok || data.error || !data.access_token) {
    const msg =
      data.error_description ||
      data.error ||
      "GitHub rejected the sign-in request. Try connecting again.";
    return noStoreJson({ error: msg }, 400);
  }

  const nowMs = Date.now();
  return noStoreJson({
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? null,
    expiresAt: typeof data.expires_in === "number" ? nowMs + data.expires_in * 1000 : null,
    refreshTokenExpiresAt:
      typeof data.refresh_token_expires_in === "number"
        ? nowMs + data.refresh_token_expires_in * 1000
        : null,
    tokenType: data.token_type ?? "bearer",
    scope: data.scope ?? "",
  });
}

function notFoundMarkdown(pathname: string): string {
  return `# 404 — Not Found

The requested path \`${pathname}\` does not exist on Interleaf.

## Helpful Links

- [Homepage](/index.md)
- [Documentation](/docs/what-is-interleaf.md)
- [Full Docs (llms-full.txt)](/docs/llms-full.txt)
- [LLM Site Index](/llms.txt)
- [Formal Specification (SPEC.md)](/SPEC.md)
- [Agent Skill (SKILL.md)](/skills/interleaf/SKILL.md)
- [XML Sitemap](/sitemap.xml)
`;
}

interface SearchEntry {
  url: string;
  path?: string;
  markdown: string;
  page: string;
  section?: string;
  heading: string;
  text: string;
}

function filterSearchEntries(entries: SearchEntry[], rawQuery: string): Omit<SearchEntry, "path" | "section">[] {
  const q = rawQuery.trim().toLowerCase();
  const terms = q.split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];
  const scored: { entry: SearchEntry; score: number }[] = [];
  for (const entry of entries) {
    const page = entry.page.toLowerCase();
    const heading = entry.heading.toLowerCase();
    const text = entry.text.toLowerCase();
    let score = 0;
    let ok = true;
    for (const t of terms) {
      let matched = false;
      if (page.includes(t)) {
        score += page === t ? 40 : 18;
        matched = true;
      }
      if (heading.includes(t)) {
        score += heading === t ? 32 : 14;
        matched = true;
      }
      if (text.includes(t)) {
        score += 5;
        matched = true;
      }
      if (!matched) {
        ok = false;
        break;
      }
    }
    if (ok && score > 0) {
      if (page.includes(q) || heading.includes(q)) score += 12;
      scored.push({ entry, score });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 20).map(({ entry }) => ({
    url: entry.url,
    markdown: entry.markdown,
    page: entry.page,
    heading: entry.heading,
    text: entry.text,
  }));
}

function resolveDocsMarkdownPath(pathname: string): string | null {
  const clean = pathname.replace(/\/+$/, "");
  if (clean === "/docs") return "/docs/index.md";
  if (clean.startsWith("/docs/") && !clean.endsWith(".md") && !clean.endsWith(".css") && !clean.endsWith(".js") && !clean.endsWith(".json") && !clean.endsWith(".txt")) {
    return `${clean}.md`;
  }
  return null;
}

const EXTRA_VIEW_SPA_ROUTES = new Set([
  "/graph",
  "/graph/",
  "/preview/graph",
  "/preview/graph/",
  "/s",
  "/s/",
  "/share",
  "/share/",
]);

const LANDING_PRELOAD_LINKS = [
  '</fonts/Puritan-Bold.woff2>; rel=preload; as=font; type="font/woff2"; crossorigin',
  '</fonts/SourceSans3-Variable.woff2>; rel=preload; as=font; type="font/woff2"; crossorigin',
  '</fonts/Literata-Variable.woff2>; rel=preload; as=font; type="font/woff2"; crossorigin',
  '</fonts/HelixMono-Regular.woff2>; rel=preload; as=font; type="font/woff2"; crossorigin',
  '</fonts/HelixMono-SemiBold.woff2>; rel=preload; as=font; type="font/woff2"; crossorigin',
  '</fonts/HelixMono-Medium.woff2>; rel=preload; as=font; type="font/woff2"; crossorigin',
];

const MARKDOWN_ROUTES: Readonly<Record<string, string>> = {
  "/": "/index.md",
  "/index.html": "/index.md",
  "/landing": "/index.md",
  "/landing/": "/index.md",
  "/about": "/about.md",
  "/about/": "/about.md",
  "/contact": "/contact.md",
  "/contact/": "/contact.md",
  "/privacy": "/privacy.md",
  "/privacy/": "/privacy.md",
};

const HSTS_VALUE = "max-age=31536000; includeSubDomains; preload";

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

interface CachedLibraryCatalogMeta {
  readonly fetchedAt: number;
  readonly packs: ReadonlyMap<string, { readonly shortTitle: string; readonly title: string; readonly description: string }>;
}

let cachedLibraryMeta: CachedLibraryCatalogMeta | null = null;
const LIBRARY_META_TTL_MS = 5 * 60 * 1000;

async function lookupLibraryPackMeta(
  env: Env,
  packId: string,
): Promise<{ readonly shortTitle: string; readonly title: string; readonly description: string } | null> {
  const key = packId.trim().toLowerCase().replace(/_/g, "-");
  if (!key) return null;
  if (cachedLibraryMeta && Date.now() - cachedLibraryMeta.fetchedAt < LIBRARY_META_TTL_MS) {
    return cachedLibraryMeta.packs.get(key) ?? null;
  }
  if (!env.LIBRARY_BUCKET) return null;
  try {
    const obj = await env.LIBRARY_BUCKET.get("catalog.json.gz");
    if (!obj?.body) return null;
    let rawJson: string;
    if (typeof DecompressionStream !== "undefined") {
      rawJson = await new Response(obj.body.pipeThrough(new DecompressionStream("gzip"))).text();
    } else {
      const bunRuntime = (globalThis as unknown as { Bun?: { gunzipSync?: (b: Uint8Array) => Uint8Array } }).Bun;
      if (!bunRuntime?.gunzipSync) return null;
      const gz = new Uint8Array(await new Response(obj.body).arrayBuffer());
      rawJson = new TextDecoder().decode(bunRuntime.gunzipSync(gz));
    }
    const parsed = JSON.parse(rawJson) as {
      packs?: Array<{ id?: string; shortTitle?: string; title?: string; description?: string }>;
    };
    const packs = new Map<string, { shortTitle: string; title: string; description: string }>();
    for (const p of parsed.packs ?? []) {
      if (!p.id) continue;
      packs.set(p.id.toLowerCase().replace(/_/g, "-"), {
        shortTitle: p.shortTitle ?? p.title ?? p.id,
        title: p.title ?? p.shortTitle ?? p.id,
        description: p.description ?? "",
      });
    }
    cachedLibraryMeta = { fetchedAt: Date.now(), packs };
    return packs.get(key) ?? null;
  } catch {
    return null;
  }
}

function formatFallbackPackTitle(packId: string): string {
  return packId
    .trim()
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

async function rewriteGraphSocialHtml(html: string, url: URL, env: Env): Promise<string> {
  const presetId = url.searchParams.get("preset")?.trim() || null;
  const packId = url.searchParams.get("pack")?.trim() || null;
  const chain = url.searchParams.get("chain")?.trim() || null;
  const ref = url.searchParams.get("ref")?.trim() || null;
  const chapter = url.searchParams.get("chapter")?.trim() || null;
  const book = url.searchParams.get("book")?.trim() || null;

  let baseTitle = "Interleaf Graph View";
  let description =
    "Interactive Scripture cross-reference network, commentary graphs, and plain-text .leaf version history.";

  if (presetId) {
    const preset = PRESETS.find((p) => p.id === presetId);
    if (preset) {
      baseTitle = preset.label;
      description = `Interactive Scripture cross-reference graph for ${preset.label} on Interleaf.`;
    }
  } else if (packId) {
    const meta = await lookupLibraryPackMeta(env, packId);
    baseTitle = meta?.shortTitle ?? formatFallbackPackTitle(packId);
    description = meta?.description
      ? `${meta.shortTitle} — ${meta.description}`
      : `Interactive Scripture cross-reference graph for ${baseTitle} on Interleaf.`;
  }

  const scopeParts: string[] = [];
  if (chain) {
    scopeParts.push(chain);
  } else if (ref) {
    scopeParts.push(humanRefLabelWasm(ref));
  } else if (chapter) {
    scopeParts.push(humanRefLabelWasm(chapter));
  } else if (book && book.toUpperCase() !== "ALL") {
    scopeParts.push(humanRefLabelWasm(book));
  }

  const fullTitle =
    presetId || packId
      ? `${baseTitle}${scopeParts.length > 0 ? ` · ${scopeParts.join(" · ")}` : ""} | Interleaf Graph`
      : "Interleaf | Graph View";

  const safeTitle = escapeHtml(fullTitle);
  const safeDesc = escapeHtml(description);
  const safeUrl = escapeHtml(url.toString());

  return html
    .replace(/<title>[\s\S]*?<\/title>/i, `<title>${safeTitle}</title>`)
    .replace(
      /<meta\s+name="description"[\s\S]*?content="[^"]*"\s*\/?>/i,
      `<meta name="description" content="${safeDesc}" />`,
    )
    .replace(
      /<meta\s+property="og:title"[\s\S]*?content="[^"]*"\s*\/?>/i,
      `<meta property="og:title" content="${safeTitle}" />`,
    )
    .replace(
      /<meta\s+property="og:description"[\s\S]*?content="[^"]*"\s*\/?>/i,
      `<meta property="og:description" content="${safeDesc}" />`,
    )
    .replace(
      /<meta\s+property="og:url"[\s\S]*?content="[^"]*"\s*\/?>/i,
      `<meta property="og:url" content="${safeUrl}" />`,
    )
    .replace(
      /<meta\s+name="twitter:title"[\s\S]*?content="[^"]*"\s*\/?>/i,
      `<meta name="twitter:title" content="${safeTitle}" />`,
    )
    .replace(
      /<meta\s+name="twitter:description"[\s\S]*?content="[^"]*"\s*\/?>/i,
      `<meta name="twitter:description" content="${safeDesc}" />`,
    )
    .replace(
      /<link\s+rel="canonical"[\s\S]*?href="[^"]*"\s*\/?>/i,
      `<link rel="canonical" href="${safeUrl}" />`,
    );
}

function withApiSecurityHeaders(request: Request, response: Response): Response {
  if (response.status === 101) return response;
  const headers = new Headers(response.headers);
  if (!headers.has("x-content-type-options")) headers.set("x-content-type-options", "nosniff");
  if (!headers.has("referrer-policy")) headers.set("referrer-policy", "no-referrer");
  if (!headers.has("x-frame-options")) headers.set("x-frame-options", "DENY");
  if (!headers.has("cross-origin-opener-policy")) {
    headers.set("cross-origin-opener-policy", "same-origin");
  }
  try {
    if (new URL(request.url).protocol === "https:" && !headers.has("strict-transport-security")) {
      headers.set("strict-transport-security", HSTS_VALUE);
    }
  } catch {
    // Ignore malformed URLs
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function withPageSecurityHeaders(request: Request, response: Response): Response {
  if (response.status === 101) return response;
  const headers = new Headers(response.headers);
  if (!headers.has("x-content-type-options")) headers.set("x-content-type-options", "nosniff");
  if (!headers.has("referrer-policy")) headers.set("referrer-policy", "strict-origin-when-cross-origin");
  if (!headers.has("x-frame-options")) headers.set("x-frame-options", "DENY");
  if (!headers.has("cross-origin-opener-policy")) {
    headers.set("cross-origin-opener-policy", "same-origin");
  }
  try {
    if (new URL(request.url).protocol === "https:" && !headers.has("strict-transport-security")) {
      headers.set("strict-transport-security", HSTS_VALUE);
    }
  } catch {
    // Ignore malformed URLs
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function isLegacyRouteBibleSocialPath(pathname: string): boolean {
  return (
    pathname === "/v2/circles" ||
    pathname.startsWith("/v2/circles/") ||
    pathname === "/v2/profile" ||
    pathname.startsWith("/v2/profile/") ||
    pathname.startsWith("/v2/profiles/") ||
    /^\/u\/[^/]+\/avatar$/.test(pathname)
  );
}

async function forwardRouteBibleSocial(request: Request, url: URL, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeadersFor(request) });
  }
  if (!env.ROUTE_BIBLE) {
    return withRequestCors(
      noStoreJson({ error: "Social routes moved to https://route.bible/api/*" }, 410),
      request,
    );
  }
  const targetPath = url.pathname.startsWith("/v2/")
    ? `/api/${url.pathname.slice(4)}`
    : url.pathname;
  const targetUrl = new URL(`${targetPath}${url.search}`, "https://route.bible");
  const forwardReq = new Request(targetUrl.toString(), {
    method: request.method,
    headers: request.headers,
    body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
  });
  const upstream = await env.ROUTE_BIBLE.fetch(forwardReq);
  return withRequestCors(upstream, request);
}

function forwardAuthOnlyHeaders(request: Request): Headers {
  const headers = new Headers({ Accept: "application/json" });
  const auth = request.headers.get("authorization");
  if (auth) headers.set("authorization", auth);
  const cookie = request.headers.get("cookie");
  if (cookie) headers.set("cookie", cookie);
  return headers;
}

function asAuthEnv(env: Env): AuthEnv | null {
  if (!env.DB || !env.USER_LEAFS) return null;
  return {
    DB: env.DB,
    USER_LEAFS: env.USER_LEAFS,
    ROUTE_BIBLE: env.ROUTE_BIBLE,
    APPLE_CLIENT_ID: env.APPLE_CLIENT_ID,
    GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: env.GOOGLE_CLIENT_SECRET,
    RESEND_API_KEY: env.RESEND_API_KEY,
    SSH_HOST: env.SSH_HOST,
    SSH_GATEWAY_SECRET: env.SSH_GATEWAY_SECRET,
  };
}

async function handleUserLeafApi(request: Request, url: URL, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeadersFor(request) });
  }
  const authEnv = asAuthEnv(env);
  if (!authEnv) {
    return withRequestCors(
      noStoreJson({ error: "Accounts are not configured on this server." }, 503),
      request,
    );
  }
  const csrf = cookieWriteOriginError(request);
  if (csrf) return withRequestCors(noStoreJson({ error: csrf }, 403), request);

  const isWs =
    url.pathname === "/api/me/ws" ||
    url.pathname === "/v2/ws" ||
    (url.pathname === "/v1/leaf" && (request.headers.get("upgrade") ?? "").toLowerCase() === "websocket");
  const parsed = extractTokenFromRequest(request, isWs);
  if (!parsed) return withRequestCors(noStoreJson({ error: "unauthorized" }, 401), request);

  if (
    (url.pathname === "/api/me/account" || url.pathname === "/v2/library") &&
    request.method === "DELETE"
  ) {
    const verified = await verifyBearerOrCookie(authEnv, request);
    if (!verified) return withRequestCors(noStoreJson({ error: "unauthorized" }, 401), request);
    if (!verified.scopes.includes("*")) {
      return withRequestCors(noStoreJson({ error: "owner scope required" }, 403), request);
    }

    if (env.ROUTE_BIBLE) {
      try {
        await env.ROUTE_BIBLE.fetch(
          new Request("https://route.bible/api/social/account", {
            method: "DELETE",
            headers: forwardAuthOnlyHeaders(request),
          }),
        );
      } catch {
        // Best-effort cleanup of route.bible social data before erasing identity
      }
    }
    await authEnv.DB.batch([
      authEnv.DB.prepare("DELETE FROM passkeys WHERE user_id = ?").bind(parsed.userId),
      authEnv.DB.prepare("DELETE FROM auth_challenges WHERE user_id = ?").bind(parsed.userId),
      authEnv.DB.prepare("DELETE FROM oauth_codes WHERE user_id = ?").bind(parsed.userId),
      authEnv.DB.prepare("DELETE FROM users WHERE id = ?").bind(parsed.userId),
    ]);

    const stub = authEnv.USER_LEAFS.get(authEnv.USER_LEAFS.idFromName(parsed.userId));
    const doRes = await stub.fetch(request);
    if (!doRes.ok) return withRequestCors(doRes, request);

    const headers = new Headers({
      ...corsHeadersFor(request),
      "content-type": "application/json",
      "cache-control": "no-store",
    });
    for (const cookie of clearSessionCookieHeaders(request.url)) {
      headers.append("set-cookie", cookie);
    }
    return new Response(JSON.stringify({ deleted: true }), { status: 200, headers });
  }

  const stub = authEnv.USER_LEAFS.get(authEnv.USER_LEAFS.idFromName(parsed.userId));
  if (url.pathname === "/api/me/email-ingest") {
    const doRes = await stub.fetch(request);
    if (!doRes.ok) return withRequestCors(doRes, request);
    const data = (await doRes.json().catch(() => null)) as Record<string, unknown> | null;
    if (!data) return withRequestCors(doRes, request);
    const domain = env.EMAIL_INGEST_DOMAIN?.trim().toLowerCase() || null;
    const token = typeof data.token === "string" && data.token ? data.token : null;
    return withRequestCors(
      noStoreJson(
        {
          ok: true,
          ...data,
          emailDomain: domain,
          emailRoutingConfigured: Boolean(domain),
          address: token && domain ? `${token}@${domain}` : null,
        },
        doRes.status,
      ),
      request,
    );
  }
  if (url.pathname.startsWith("/api/me/live-shares/") && request.method === "DELETE") {
    const doRes = await stub.fetch(request);
    if (doRes.ok) {
      const cloned = doRes.clone();
      try {
        const data = (await cloned.json()) as { token?: string | null };
        if (data?.token) {
          await purgeLiveShareEdgeCache(data.token, url.origin, request.headers.get("origin"));
        }
      } catch {
        // Best-effort edge cache purge
      }
    }
    return withRequestCors(doRes, request);
  }
  if (
    env.ROUTE_BIBLE &&
    request.method === "POST" &&
    (url.pathname === "/v2/events" || url.pathname === "/api/me/mutate")
  ) {
    const rawBody = await request.text();
    const doRes = await stub.fetch(
      new Request(request.url, {
        method: request.method,
        headers: request.headers,
        body: rawBody,
      }),
    );
    if (doRes.ok && rawBody) {
      try {
        const body = JSON.parse(rawBody) as Record<string, unknown>;
        const rawEvents: unknown[] = [];
        if (url.pathname === "/v2/events" && Array.isArray(body.events)) {
          rawEvents.push(...body.events);
        } else if (url.pathname === "/api/me/mutate") {
          if (Array.isArray(body.sidecarEvents)) rawEvents.push(...body.sidecarEvents);
          if (Array.isArray(body.ops)) {
            for (const op of body.ops) {
              if (
                op &&
                typeof op === "object" &&
                (op as Record<string, unknown>).op === "sidecar.events" &&
                Array.isArray((op as Record<string, unknown>).events)
              ) {
                rawEvents.push(...((op as Record<string, unknown>).events as unknown[]));
              }
            }
          }
        }
        const schedEvents = rawEvents.filter((ev) => {
          if (!ev || typeof ev !== "object" || Array.isArray(ev)) return false;
          const kind = (ev as Record<string, unknown>).kind;
          return kind === "schedule.day.set" || kind === "schedule.progress.cleared";
        });
        if (schedEvents.length > 0) {
          const mirrorHeaders = forwardAuthOnlyHeaders(request);
          mirrorHeaders.set("content-type", "application/json");
          await env.ROUTE_BIBLE.fetch(
            new Request("https://route.bible/api/circles/sync-events", {
              method: "POST",
              headers: mirrorHeaders,
              body: JSON.stringify({ events: schedEvents }),
            }),
          );
        }
      } catch {
        // Mirroring into route.bible Reading Circles is best-effort and must never fail .leaf sync
      }
    }
    return withRequestCors(doRes, request);
  }
  const doRes = await stub.fetch(request);
  return withRequestCors(doRes, request);
}

function getEdgeDefaultCache(): Cache | null {
  try {
    const c = (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
    return c && typeof c.match === "function" && typeof c.put === "function" ? c : null;
  } catch {
    return null;
  }
}

async function purgeLiveShareEdgeCache(
  token: string,
  workerOrigin: string,
  requestOrigin: string | null,
): Promise<void> {
  const cache = getEdgeDefaultCache();
  if (!cache) return;
  const origins = new Set<string>([workerOrigin]);
  if (requestOrigin && /^https?:\/\//.test(requestOrigin)) {
    origins.add(requestOrigin.replace(/\/+$/, ""));
  }
  for (const origin of origins) {
    try {
      await cache.delete(new Request(`${origin}/live/${token}.leaf`));
    } catch {
      // Ignore cache delete errors
    }
  }
}

async function handlePublicLiveShareRoute(
  request: Request,
  url: URL,
  env: Env,
): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "If-None-Match, Accept",
        "Access-Control-Max-Age": "86400",
      },
    });
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { Allow: "GET, HEAD, OPTIONS", "X-Robots-Tag": "noindex, nofollow" },
    });
  }

  const rawSeg = url.pathname.slice("/live/".length);
  const hasLeafSuffix = /\.leaf$/i.test(rawSeg);
  const accept = (request.headers.get("accept") ?? "").toLowerCase();
  const wantsHtml = !hasLeafSuffix && accept.includes("text/html") && !accept.startsWith("text/plain");

  // Browser click on `/live/lf1...` serves the Reader SPA shell cleanly so the user gets
  // a 1-tap Follow banner without leaving the origin or creating a server-rendered DB view.
  if (wantsHtml) {
    const indexRes = await env.ASSETS.fetch(new Request(new URL("/", url.origin), request));
    const headers = new Headers(indexRes.headers);
    headers.set("Vary", "Accept");
    headers.set("X-Robots-Tag", "noindex, nofollow");
    return withPageSecurityHeaders(
      request,
      new Response(request.method === "HEAD" ? null : indexRes.body, {
        status: indexRes.status,
        headers,
      }),
    );
  }

  const parsed = parseLiveShareToken(decodeURIComponent(rawSeg));
  if (!parsed || !env.USER_LEAFS) {
    return new Response("Live Space not found.", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex, nofollow",
      },
    });
  }

  const canonicalUrl = `${url.origin}/live/${parsed.raw}.leaf`;
  const cache = getEdgeDefaultCache();
  const cacheKey = new Request(canonicalUrl, { method: "GET" });
  const clientInm = request.headers.get("if-none-match");

  const matchInm = (etag: string | null): boolean => {
    if (!etag || !clientInm) return false;
    return clientInm.split(",").some((part) => {
      const clean = part.trim();
      return clean === "*" || clean === etag || clean === `W/${etag}`;
    });
  };

  if (cache) {
    try {
      const cached = await cache.match(cacheKey);
      if (cached) {
        if (matchInm(cached.headers.get("etag"))) {
          return new Response(null, { status: 304, headers: cached.headers });
        }
        return new Response(request.method === "HEAD" ? null : cached.body, {
          status: cached.status,
          headers: cached.headers,
        });
      }
    } catch {
      // Proceed to origin DO if Cache API is unavailable
    }
  }

  const stub = env.USER_LEAFS.get(env.USER_LEAFS.idFromName(parsed.userId));
  // Fill edge cache with a full 200 GET from the DO (never pass client If-None-Match on cache fill)
  const doReq = new Request(canonicalUrl, {
    method: cache ? "GET" : request.method,
    headers: cache ? { accept: "text/plain" } : request.headers,
  });
  const doRes = await stub.fetch(doReq);
  if (cache && doRes.status === 200) {
    try {
      await cache.put(cacheKey, doRes.clone());
    } catch {
      // Ignore edge cache put errors
    }
  }
  if (doRes.status === 200 && matchInm(doRes.headers.get("etag"))) {
    return new Response(null, { status: 304, headers: doRes.headers });
  }
  if (request.method === "HEAD" && doRes.status === 200) {
    return new Response(null, { status: 200, headers: doRes.headers });
  }
  return doRes;
}

async function handleEmailIngestRoute(request: Request, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeadersFor(request) });
  }
  if (!env.USER_LEAFS) {
    return withRequestCors(
      noStoreJson({ ok: false, error: "Accounts are not configured on this server." }, 503),
      request,
    );
  }
  const parsed = parseEmailIngestToken(request.headers.get("x-interleaf-ingest-token"));
  if (!parsed) {
    return withRequestCors(
      noStoreJson({ ok: false, error: "Invalid or missing email ingest token." }, 401),
      request,
    );
  }
  const stub = env.USER_LEAFS.get(env.USER_LEAFS.idFromName(parsed.userId));
  return withRequestCors(await stub.fetch(request), request);
}

function buildTerminalConnectScript(origin: string): string {
  const cleanOrigin = origin.replace(/\/+$/, "");
  const minCliVersion = String(rootPkg.version || "0.13.1");
  return `#!/usr/bin/env sh
# Interleaf one-command terminal entry (0ms local TTY, zero sudo, SHA-256 verified).
# Usage:
#   sh -c "$(curl -fsSL ${cleanOrigin}/sh)" -- h1_<code>
#   sh -c "$(curl -fsSL ${cleanOrigin}/sh)" -- lf1.<userId>.<secret>
set -eu

ORIGIN="\${INTERLEAF_ORIGIN:-${cleanOrigin}}"
REPO="\${INTERLEAF_REPO:-dpshde/interleaf}"
MIN_VER="${minCliVersion}"
CACHE_DIR="\${XDG_CACHE_HOME:-$HOME/.cache}/interleaf/bin"
CACHED_BIN="$CACHE_DIR/interleaf"

bin_ok() {
  [ -x "$1" ] || return 1
  "$1" connect --help >/dev/null 2>&1 || return 1
  if [ -n "\${INTERLEAF_NO_UPDATE:-}" ]; then
    return 0
  fi
  VER="$("$1" --version 2>/dev/null | awk '{ print $2; exit }')"
  [ "$VER" = "dev" ] && return 0
  awk -v a="$VER" -v b="$MIN_VER" 'BEGIN {
    na = split(a, va, "."); nb = split(b, vb, ".");
    if (na < 3 || nb < 3) exit 1;
    for (i = 1; i <= 3; i++) {
      if (va[i]+0 > vb[i]+0) exit 0;
      if (va[i]+0 < vb[i]+0) exit 1;
    }
    exit 0;
  }'
}

BIN=""
if command -v interleaf >/dev/null 2>&1; then
  FOUND="$(command -v interleaf)"
  if bin_ok "$FOUND"; then
    BIN="$FOUND"
  fi
fi
if [ -z "$BIN" ] && bin_ok "$HOME/.local/bin/interleaf"; then
  BIN="$HOME/.local/bin/interleaf"
fi
if [ -z "$BIN" ] && bin_ok "$CACHED_BIN"; then
  BIN="$CACHED_BIN"
fi

if [ -z "$BIN" ]; then
  case "$(uname -s)" in
    Darwin*) OS="darwin" ;;
    Linux*)  OS="linux" ;;
    *)
      echo "interleaf: unsupported OS $(uname -s)" >&2
      exit 1
      ;;
  esac
  case "$(uname -m)" in
    arm64|aarch64) ARCH="arm64" ;;
    x86_64|amd64)  ARCH="amd64" ;;
    *)
      echo "interleaf: unsupported architecture $(uname -m)" >&2
      exit 1
      ;;
  esac

  ASSET="interleaf_\${OS}_\${ARCH}.tar.gz"
  BASE_URL="https://github.com/\${REPO}/releases/latest/download"
  TMP_DIR="$(mktemp -d)"
  trap 'rm -rf "$TMP_DIR"' EXIT INT TERM

  echo "Downloading interleaf (\${OS}/\${ARCH})..." >&2
  curl -fsSL "\${BASE_URL}/\${ASSET}" -o "\${TMP_DIR}/\${ASSET}"
  curl -fsSL "\${BASE_URL}/checksums.txt" -o "\${TMP_DIR}/checksums.txt"

  EXPECTED="$(awk -v name="$ASSET" '$2 == name || $2 == "*" name { print $1; exit }' "\${TMP_DIR}/checksums.txt")"
  if [ -z "$EXPECTED" ]; then
    echo "interleaf: missing checksum entry for \${ASSET}" >&2
    exit 1
  fi
  if command -v sha256sum >/dev/null 2>&1; then
    ACTUAL="$(sha256sum "\${TMP_DIR}/\${ASSET}" | awk '{ print $1 }')"
  elif command -v shasum >/dev/null 2>&1; then
    ACTUAL="$(shasum -a 256 "\${TMP_DIR}/\${ASSET}" | awk '{ print $1 }')"
  else
    echo "interleaf: neither shasum nor sha256sum found; refusing unverified binary" >&2
    exit 1
  fi
  if [ "$ACTUAL" != "$EXPECTED" ]; then
    echo "interleaf: SHA-256 mismatch for \${ASSET}" >&2
    exit 1
  fi

  mkdir -p "$CACHE_DIR"
  tar -xzf "\${TMP_DIR}/\${ASSET}" -C "$TMP_DIR"
  chmod 755 "\${TMP_DIR}/interleaf"
  mv "\${TMP_DIR}/interleaf" "$CACHED_BIN"
  rm -rf "$TMP_DIR"
  trap - EXIT INT TERM
  BIN="$CACHED_BIN"
fi

if [ $# -eq 0 ]; then
  if [ ! -t 0 ] && (: </dev/tty) 2>/dev/null; then
    exec "$BIN" --origin "$ORIGIN" edit --tui --remote </dev/tty
  fi
  exec "$BIN" --origin "$ORIGIN" edit --tui --remote
fi

if [ ! -t 0 ] && (: </dev/tty) 2>/dev/null; then
  exec "$BIN" --origin "$ORIGIN" connect "$@" </dev/tty
fi
exec "$BIN" --origin "$ORIGIN" connect "$@"
`;
}

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx?: { waitUntil?: (p: Promise<unknown>) => void },
  ): Promise<Response> {
    const url = new URL(request.url);
    const accept = request.headers.get("accept") ?? "";
    const isRead = request.method === "GET" || request.method === "HEAD";

    // Canonical apex redirect: www.interleaf.bible -> https://interleaf.bible
    if (url.hostname.toLowerCase() === "www.interleaf.bible") {
      return new Response(null, {
        status: 301,
        headers: {
          location: `https://interleaf.bible${url.pathname}${url.search}`,
          "cache-control": "public, max-age=3600",
        },
      });
    }

    // First-party account.route.bible & legacy vault.selah.tools host redirects -> path-first route.bible UI
    const isAccountHost = isRouteBibleAccountHost(url.hostname);
    const isVaultAlias = isLegacyVaultHost(url.hostname);
    if (isRead && (isAccountHost || isVaultAlias)) {
      if (
        url.pathname === "/account" ||
        url.pathname === "/account/" ||
        url.pathname === "/account.html" ||
        (isAccountHost && (url.pathname === "/" || url.pathname === "/index.html"))
      ) {
        return new Response(null, {
          status: 301,
          headers: {
            location: `https://route.bible/account${url.search}`,
            "cache-control": "public, max-age=300",
          },
        });
      }
      if (
        url.pathname === "/vault" ||
        url.pathname === "/vault/" ||
        url.pathname === "/save" ||
        (isVaultAlias && (url.pathname === "/" || url.pathname === "/index.html"))
      ) {
        return new Response(null, {
          status: 301,
          headers: {
            location: `https://route.bible/vault${url.search}`,
            "cache-control": "public, max-age=300",
          },
        });
      }
    }

    // Auth provider config (used by route.bible/account SSR & client hydration)
    if (url.pathname === "/config.json") {
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: corsHeadersFor(request) });
      }
      if (isRead) {
        return withApiSecurityHeaders(
          request,
          withRequestCors(
            noStoreJson({
              appleClientId: env.APPLE_CLIENT_ID || null,
              googleClientId: env.GOOGLE_CLIENT_ID || null,
              googleConfigured: googleOAuthConfigured(env),
              emailConfigured: emailDeliveryConfigured(env),
              sshHost: env.SSH_HOST?.trim() || null,
              interleafBackend: true,
              accountsConfigured: Boolean(env.DB && env.USER_LEAFS),
            }),
            request,
          ),
        );
      }
    }

    // Pre-compressed Brotli-11 binary corpus pack (`/pack/corpus-web.ilpack`)
    if (url.pathname === "/pack/corpus-web.ilpack" && isRead) {
      const assetRes = await env.ASSETS.fetch(new Request(new URL("/data/corpus-web.ilpack.br", url.origin)));
      if (assetRes.ok) {
        const headers = new Headers();
        headers.set("Content-Type", "application/octet-stream");
        headers.set("Content-Encoding", "br");
        headers.set("Cache-Control", "public, max-age=86400");
        headers.set("Vary", "Accept-Encoding");
        headers.set("Access-Control-Allow-Origin", "*");
        const cl = assetRes.headers.get("content-length");
        if (cl) headers.set("Content-Length", cl);
        const etag = assetRes.headers.get("etag");
        if (etag) headers.set("ETag", etag);
        const init = {
          status: 200,
          headers,
          encodeBody: "manual",
        } as ResponseInit;
        return new Response(request.method === "HEAD" ? null : assetRes.body, init);
      }
      return new Response("Corpus pack unavailable", { status: 404 });
    }

    // Pre-compressed Brotli-11 zero-ML v6-Det search pack (`/pack/search-pack.json`)
    if (url.pathname === "/pack/search-pack.json" && isRead) {
      const assetRes = await env.ASSETS.fetch(new Request(new URL("/data/search-pack.json.br", url.origin)));
      if (assetRes.ok) {
        const headers = new Headers();
        headers.set("Content-Type", "application/json; charset=utf-8");
        headers.set("Content-Encoding", "br");
        headers.set("Cache-Control", "public, max-age=86400");
        headers.set("Vary", "Accept-Encoding");
        headers.set("Access-Control-Allow-Origin", "*");
        const cl = assetRes.headers.get("content-length");
        if (cl) headers.set("Content-Length", cl);
        const etag = assetRes.headers.get("etag");
        if (etag) headers.set("ETag", etag);
        const init = {
          status: 200,
          headers,
          encodeBody: "manual",
        } as ResponseInit;
        return new Response(request.method === "HEAD" ? null : assetRes.body, init);
      }
      return new Response("Search pack unavailable", { status: 404 });
    }

    // Pre-compressed Brotli-11 tiny pure-Rust int8 extraction pack (`/pack/extract-pack.json`)
    if (url.pathname === "/pack/extract-pack.json" && isRead) {
      const assetRes = await env.ASSETS.fetch(new Request(new URL("/data/extract-pack.json.br", url.origin)));
      if (assetRes.ok) {
        const headers = new Headers();
        headers.set("Content-Type", "application/json; charset=utf-8");
        headers.set("Content-Encoding", "br");
        headers.set("Cache-Control", "public, max-age=86400");
        headers.set("Vary", "Accept-Encoding");
        headers.set("Access-Control-Allow-Origin", "*");
        const cl = assetRes.headers.get("content-length");
        if (cl) headers.set("Content-Length", cl);
        const etag = assetRes.headers.get("etag");
        if (etag) headers.set("ETag", etag);
        const init = {
          status: 200,
          headers,
          encodeBody: "manual",
        } as ResponseInit;
        return new Response(request.method === "HEAD" ? null : assetRes.body, init);
      }
      return new Response("Extract pack unavailable", { status: 404 });
    }

    // Public capability-token Live Spaces (`/live/lf1.<userId>.<secret>` and `.leaf`)
    if (url.pathname.startsWith("/live/")) {
      return withApiSecurityHeaders(request, await handlePublicLiveShareRoute(request, url, env));
    }

    // Public Interleaf Open Library & Full Interleaf QL API (`/v1/library/*`)
    if (url.pathname === "/v1/library" || url.pathname.startsWith("/v1/library/")) {
      return withApiSecurityHeaders(request, await handlePublicLibraryApiRoute(request, url, env, ctx));
    }

    // Pre-compressed Open `.leaf` Library hosted in R2 (`/library/catalog.json`, `/library/chapters/*`, & `/library/<path>.leaf`)
    if (url.pathname.startsWith("/library/")) {
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
            "Access-Control-Allow-Headers": "If-None-Match, Accept-Encoding",
            "Access-Control-Max-Age": "86400",
          },
        });
      }
      if (!isRead) {
        return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD, OPTIONS" } });
      }
      if (!env.LIBRARY_BUCKET) {
        return new Response("Open .leaf library is not configured on this server.", { status: 404 });
      }
      const rawRel = url.pathname.slice("/library/".length);
      const isCatalog = rawRel === "catalog.json" || rawRel === "chapters/index.json";
      const isSafeGraph =
        !isCatalog &&
        rawRel.length > 18 &&
        rawRel.length <= 128 &&
        !rawRel.includes("..") &&
        !rawRel.includes("//") &&
        /^graphs\/[a-z0-9_-]+\.graph\.json$/.test(rawRel);
      const isSafeLeaf =
        !isCatalog &&
        !isSafeGraph &&
        rawRel.length > 5 &&
        rawRel.length <= 128 &&
        !rawRel.includes("..") &&
        !rawRel.includes("//") &&
        /^[a-z0-9_-]+(?:\/[a-zA-Z0-9._-]+){0,2}\.leaf$/.test(rawRel);
      if (!isCatalog && !isSafeGraph && !isSafeLeaf) {
        return new Response("Not Found", { status: 404 });
      }

      const acceptEncoding = request.headers.get("accept-encoding") ?? "";
      const wantsBr = /\bbr\b/i.test(acceptEncoding);
      const wantsGzip = !wantsBr && /\bgzip\b/i.test(acceptEncoding);
      let variant: "br" | "gzip" | "identity" = wantsBr ? "br" : wantsGzip ? "gzip" : "identity";
      let r2Key = variant === "br" ? `${rawRel}.br` : `${rawRel}.gz`;

      let obj =
        request.method === "HEAD"
          ? await env.LIBRARY_BUCKET.head(r2Key)
          : await env.LIBRARY_BUCKET.get(r2Key);
      if (!obj && variant === "br") {
        // Graceful fallback to `.gz` when only gzipped chapter shards are present
        variant = "gzip";
        r2Key = `${rawRel}.gz`;
        obj =
          request.method === "HEAD"
            ? await env.LIBRARY_BUCKET.head(r2Key)
            : await env.LIBRARY_BUCKET.get(r2Key);
      }
      if (!obj) {
        return new Response("Library artifact not found.", { status: 404 });
      }

      const baseTag = (obj.httpEtag ?? `${rawRel}-${obj.size}`).replace(/^W\//, "").replace(/^"|"$/g, "");
      const etag = `"${baseTag}-${variant}"`;
      const headers = new Headers();
      headers.set("Content-Type", isCatalog || isSafeGraph ? "application/json; charset=utf-8" : "text/plain; charset=utf-8");
      headers.set(
        "Cache-Control",
        isCatalog
          ? "public, max-age=300, stale-while-revalidate=3600"
          : "public, max-age=86400, stale-while-revalidate=604800",
      );
      headers.set("Vary", "Accept-Encoding");
      headers.set("ETag", etag);
      headers.set("Access-Control-Allow-Origin", "*");
      headers.set("Access-Control-Expose-Headers", "ETag, Content-Length, X-Interleaf-Compression");
      headers.set("X-Interleaf-Compression", variant);
      headers.set("X-Content-Type-Options", "nosniff");
      if (isSafeLeaf && url.searchParams.get("download") === "1") {
        const dlName = rawRel.replace(/\//g, "-");
        headers.set("Content-Disposition", `attachment; filename="${dlName}"`);
      }

      const inm = request.headers.get("if-none-match");
      if (inm && inm.split(",").some((t) => t.trim() === etag || t.trim() === `W/${etag}`)) {
        return new Response(null, { status: 304, headers });
      }

      if (variant === "br" || variant === "gzip") {
        headers.set("Content-Encoding", variant);
        headers.set("Content-Length", String(obj.size));
        const init = {
          status: 200,
          headers,
          encodeBody: "manual",
        } as ResponseInit;
        return new Response(request.method === "HEAD" ? null : (obj.body ?? null), init);
      }

      // Plain-text fallback for clients without Accept-Encoding (e.g. bare `curl`):
      // stream-decompress `.gz` transparently so every URL returns readable UTF-8 `.leaf` / JSON.
      if (request.method === "HEAD") {
        return new Response(null, { status: 200, headers });
      }
      if (!obj.body) {
        return new Response(null, { status: 200, headers });
      }
      if (typeof DecompressionStream !== "undefined") {
        return new Response(obj.body.pipeThrough(new DecompressionStream("gzip")), { status: 200, headers });
      }
      // Bun <1.3 test runtime fallback where global DecompressionStream is absent
      const bunRuntime = (globalThis as unknown as { Bun?: { gunzipSync?: (b: Uint8Array) => Uint8Array<ArrayBuffer> } }).Bun;
      if (bunRuntime?.gunzipSync) {
        const rawGz = new Uint8Array(await new Response(obj.body).arrayBuffer());
        return new Response(bunRuntime.gunzipSync(rawGz), { status: 200, headers });
      }
      headers.set("Content-Encoding", "gzip");
      headers.set("Content-Length", String(obj.size));
      return new Response(obj.body, { status: 200, headers, encodeBody: "manual" } as ResponseInit);
    }

    // Ad-Hoc signed iOS OTA distribution (`/ios/` and alternative `/ios/raw/`)
    if (url.pathname === "/ios" || url.pathname.startsWith("/ios/")) {
      if (!isRead) {
        return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
      }
      if (url.pathname === "/ios") {
        return Response.redirect(new URL("/ios/", url.origin).toString(), 302);
      }
      if (url.pathname === "/ios/raw") {
        return Response.redirect(new URL("/ios/raw/", url.origin).toString(), 302);
      }
      if (!env.OTA_BUCKET) {
        return new Response("iOS OTA hosting is not configured on this server.", { status: 404 });
      }
      const OTA_FILES: Record<string, { key: string; contentType: string; cacheControl: string }> = {
        "/ios/": { key: "index.html", contentType: "text/html; charset=utf-8", cacheControl: "no-cache" },
        "/ios/index.html": { key: "index.html", contentType: "text/html; charset=utf-8", cacheControl: "no-cache" },
        "/ios/manifest.plist": {
          key: "manifest.plist",
          contentType: "application/xml; charset=utf-8",
          cacheControl: "no-cache",
        },
        "/ios/Interleaf.ipa": {
          key: "Interleaf.ipa",
          contentType: "application/octet-stream",
          cacheControl: "no-cache",
        },
        "/ios/version.json": {
          key: "version.json",
          contentType: "application/json; charset=utf-8",
          cacheControl: "no-cache",
        },
        "/ios/icon-512.png": { key: "icon-512.png", contentType: "image/png", cacheControl: "public, max-age=3600" },
        "/ios/icon-57.png": { key: "icon-57.png", contentType: "image/png", cacheControl: "public, max-age=3600" },
        "/ios/raw/": { key: "raw/index.html", contentType: "text/html; charset=utf-8", cacheControl: "no-cache" },
        "/ios/raw/index.html": {
          key: "raw/index.html",
          contentType: "text/html; charset=utf-8",
          cacheControl: "no-cache",
        },
        "/ios/raw/manifest.plist": {
          key: "raw/manifest.plist",
          contentType: "application/xml; charset=utf-8",
          cacheControl: "no-cache",
        },
        "/ios/raw/InterleafRaw.ipa": {
          key: "raw/InterleafRaw.ipa",
          contentType: "application/octet-stream",
          cacheControl: "no-cache",
        },
        "/ios/raw/version.json": {
          key: "raw/version.json",
          contentType: "application/json; charset=utf-8",
          cacheControl: "no-cache",
        },
        "/ios/raw/icon-512.png": {
          key: "raw/icon-512.png",
          contentType: "image/png",
          cacheControl: "public, max-age=3600",
        },
        "/ios/raw/icon-57.png": {
          key: "raw/icon-57.png",
          contentType: "image/png",
          cacheControl: "public, max-age=3600",
        },
      };
      const entry = OTA_FILES[url.pathname];
      if (!entry) {
        return new Response("Not Found", { status: 404 });
      }
      const obj =
        request.method === "HEAD"
          ? await env.OTA_BUCKET.head(entry.key)
          : await env.OTA_BUCKET.get(entry.key);
      if (!obj) {
        return new Response("iOS OTA artifact not yet uploaded.", { status: 404 });
      }
      const headers = new Headers();
      headers.set("Content-Type", entry.contentType);
      headers.set("Cache-Control", entry.cacheControl);
      headers.set("Content-Length", String(obj.size));
      headers.set("X-Content-Type-Options", "nosniff");
      headers.set("X-Robots-Tag", "noindex, nofollow");
      if (obj.httpEtag) headers.set("ETag", obj.httpEtag);
      return new Response(request.method === "HEAD" ? null : (obj.body ?? null), {
        status: 200,
        headers,
      });
    }

    // OpenAPI 3.1.0 specification (`/openapi.json` and `/docs/openapi.json`, bound to active origin)
    if (url.pathname === "/openapi.json" || url.pathname === "/docs/openapi.json") {
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: corsHeadersFor(request) });
      }
      if (isRead) {
        const body = JSON.stringify(buildOpenApiSpec(url.origin), null, 2) + "\n";
        return withApiSecurityHeaders(
          request,
          new Response(request.method === "HEAD" ? null : body, {
            status: 200,
            headers: {
              "Content-Type": "application/openapi+json; charset=utf-8",
              "Access-Control-Allow-Origin": "*",
              "Cache-Control": "public, max-age=300",
            },
          }),
        );
      }
    }

    // Zero-auth Public Read-Only Streamable HTTP MCP server (`/mcp/public`)
    if (url.pathname === "/mcp/public" || url.pathname === "/mcp/public/") {
      return withApiSecurityHeaders(request, await handlePublicMcpRequest(request, url, env));
    }

    // Streamable HTTP Model Context Protocol server (`/mcp`, authenticated personal `.leaf` vault)
    if (url.pathname === "/mcp") {
      return withApiSecurityHeaders(request, await handleMcpRequest(request, url, asAuthEnv(env), env));
    }

    // Donated first-party auth & OAuth 2.1 + PKCE routes (`/auth/*`, `/oauth/*`, `/connect`, RFC 8414 & RFC 9728 discovery)
    if (
      url.pathname.startsWith("/auth/") ||
      url.pathname.startsWith("/oauth/") ||
      url.pathname === "/.well-known/oauth-authorization-server" ||
      url.pathname === "/.well-known/oauth-protected-resource" ||
      url.pathname === "/.well-known/oauth-protected-resource/mcp" ||
      url.pathname === "/connect"
    ) {
      const authEnv = asAuthEnv(env);
      if (!authEnv) {
        if (request.method === "OPTIONS") {
          return new Response(null, { status: 204, headers: corsHeadersFor(request) });
        }
        return withApiSecurityHeaders(
          request,
          withRequestCors(
            noStoreJson({ error: "Accounts are not configured on this server." }, 503),
            request,
          ),
        );
      }
      const authRes = await handleAuthAndOAuth(request, authEnv);
      if (authRes) return withApiSecurityHeaders(request, authRes);
    }

    // One-time browser sign-in handoff SPA entry (`/auth/handoff#<code>`) — serves `index.html` with `no-store`
    if (isRead && (url.pathname === "/auth/handoff" || url.pathname === "/auth/handoff/")) {
      const spaRes = await env.ASSETS.fetch(new Request(new URL("/", url.origin), request));
      const headers = new Headers(spaRes.headers);
      headers.set("Cache-Control", "no-store");
      headers.set("X-Robots-Tag", "noindex, nofollow");
      return withPageSecurityHeaders(request, new Response(spaRes.body, { status: spaRes.status, headers }));
    }

    // Legacy route.bible social paths (`/v2/circles*`, `/v2/profile*`, `/v2/profiles/*`, `/u/:handle/avatar`)
    // forwarded to `route-bible` (`route-bible-social` D1) when `ROUTE_BIBLE` is bound; 410 on standalone Interleaf.
    if (isLegacyRouteBibleSocialPath(url.pathname)) {
      return withApiSecurityHeaders(request, await forwardRouteBibleSocial(request, url, env));
    }

    // Capability-token Email-to-.leaf ingest endpoints (`/v1/ingest/email/*`)
    if (url.pathname.startsWith("/v1/ingest/email/")) {
      return withApiSecurityHeaders(request, await handleEmailIngestRoute(request, env));
    }

    // Public minimal `.leaf` API (`/v1/leaf`) + first-party `/api/me/*` and `/v2/*` routes
    if (
      url.pathname === "/v1/leaf" ||
      url.pathname === "/api/me" ||
      url.pathname.startsWith("/api/me/") ||
      url.pathname === "/v2" ||
      url.pathname.startsWith("/v2/")
    ) {
      return withApiSecurityHeaders(request, await handleUserLeafApi(request, url, env));
    }

    // Optional Single-Repo GitHub App OAuth exchange & refresh (zero server DB or stored user data)
    if (url.pathname.startsWith("/api/github/")) {
      return withApiSecurityHeaders(request, await handleGitHubApi(request, url, env));
    }

    // Stateless one-shot YouVersion Platform OAuth import (zero server DB or stored tokens)
    if (url.pathname.startsWith("/api/youversion/")) {
      return withApiSecurityHeaders(request, await handleYouVersionApi(request, url, env));
    }

    // One-command terminal bootstrapper (`sh -c "$(curl -fsSL <origin>/sh)" -- h1_<code>`)
    if (isRead && (url.pathname === "/sh" || url.pathname === "/sh/")) {
      return withApiSecurityHeaders(
        request,
        new Response(buildTerminalConnectScript(url.origin), {
          status: 200,
          headers: {
            "Content-Type": "text/x-shellscript; charset=utf-8",
            "Cache-Control": "public, max-age=300",
          },
        }),
      );
    }

    // Dedicated pre-rendered `/landing` page — serves static SSR HTML + inlined CSS directly
    // (no SPA Reader JS/CSS/WASM blocking first paint; HTTP Link headers enable Cloudflare 103 Early Hints)
    if (url.pathname === "/landing" || url.pathname === "/landing/") {
      if (accept.includes("text/markdown")) {
        const mdRes = await env.ASSETS.fetch(new Request(new URL("/index.md", url.origin), request));
        if (mdRes.ok) {
          const headers = new Headers(mdRes.headers);
          headers.set("Content-Type", "text/markdown; charset=utf-8");
          headers.set("Vary", "Accept");
          headers.set("Access-Control-Allow-Origin", "*");
          headers.set("Cache-Control", "public, max-age=300, stale-while-revalidate=86400");
          return new Response(mdRes.body, { status: mdRes.status, headers });
        }
      }
      const landingRes = await env.ASSETS.fetch(new Request(new URL("/landing/", url.origin), request));
      const headers = new Headers(landingRes.headers);
      headers.set("Vary", "Accept");
      headers.set("Cache-Control", "public, max-age=0, must-revalidate");
      for (const link of LANDING_PRELOAD_LINKS) {
        headers.append("Link", link);
      }
      return withPageSecurityHeaders(request, new Response(landingRes.body, { status: landingRes.status, headers }));
    }

    // Dedicated interactive Interleaf QL & Public Library API Workbench (`/ql`, `/query`)
    if (
      url.pathname === "/ql" ||
      url.pathname === "/ql/" ||
      url.pathname === "/query" ||
      url.pathname === "/query/"
    ) {
      if (accept.includes("text/markdown")) {
        const mdRes = await env.ASSETS.fetch(
          new Request(new URL("/docs/automate/library-api.md", url.origin), request),
        );
        if (mdRes.ok) {
          const headers = new Headers(mdRes.headers);
          headers.set("Content-Type", "text/markdown; charset=utf-8");
          headers.set("Vary", "Accept");
          headers.set("Access-Control-Allow-Origin", "*");
          headers.set("Cache-Control", "public, max-age=300, stale-while-revalidate=86400");
          return new Response(mdRes.body, { status: mdRes.status, headers });
        }
      }
      const qlRes = await env.ASSETS.fetch(new Request(new URL("/ql/", url.origin), request));
      const headers = new Headers(qlRes.headers);
      headers.set("Vary", "Accept");
      headers.set("Cache-Control", "public, max-age=0, must-revalidate");
      return withPageSecurityHeaders(request, new Response(qlRes.body, { status: qlRes.status, headers }));
    }

    // Optional extra UI views (`/graph`, `/s`) — serves the SPA shell cleanly
    if (EXTRA_VIEW_SPA_ROUTES.has(url.pathname)) {
      const isShareRoute =
        url.pathname === "/s" ||
        url.pathname === "/s/" ||
        url.pathname === "/share" ||
        url.pathname === "/share/";
      if (accept.includes("text/markdown")) {
        const mdBody = isShareRoute
          ? `# Interleaf Read-Only Share Preview\n\nSelf-contained, zero-server read-only preview at \`/s#v1.<payload>\`. Decodes a compressed \`.leaf\` study (full file or query-filtered subsection) directly in the browser with a toggle between pretty reading view and raw \`.leaf\` syntax.\n`
          : `# Interleaf Graph View (Optional Extra View)\n\nInteractive browser view at \`/graph\` visualizing \`.leaf\` cross-references (\`flowchart\`) and study version history (\`gitGraph\`) via \`pele\` (pele.run), with shareable preset & Open \`.leaf\` Library URLs (\`?preset=<id>\`, \`?pack=<id>&book=<BOOK>&chapter=<BOOK.CH>&chain=<name>&ref=<REF>\`), clickable node inspection, and one-way Mermaid, JSON Canvas (\`.canvas\`), and Git (\`.bundle\`) exports.\n`;
        return new Response(
          mdBody,
          {
            status: 200,
            headers: {
              "Content-Type": "text/markdown; charset=utf-8",
              Vary: "Accept",
              "Access-Control-Allow-Origin": "*",
            },
          },
        );
      }
      const indexUrl = new URL("/", url.origin);
      const indexRes = await env.ASSETS.fetch(new Request(indexUrl, request));
      const headers = new Headers(indexRes.headers);
      headers.set("Vary", "Accept");
      headers.set("Cache-Control", "public, max-age=0, must-revalidate");
      if (isShareRoute) {
        headers.set("X-Robots-Tag", "noindex, follow");
      }
      if (!isShareRoute && request.method === "GET" && indexRes.ok) {
        const rawHtml = await indexRes.text();
        const patched = await rewriteGraphSocialHtml(rawHtml, url, env);
        headers.delete("Content-Length");
        return withPageSecurityHeaders(request, new Response(patched, { status: indexRes.status, headers }));
      }
      return withPageSecurityHeaders(request, new Response(indexRes.body, { status: indexRes.status, headers }));
    }

    // Rex-compatible structured search endpoint: `/docs/search.json?q=<terms>`
    if (url.pathname === "/docs/search.json" && url.searchParams.has("q")) {
      const idxUrl = new URL("/docs/search.json", url.origin);
      const idxRes = await env.ASSETS.fetch(new Request(idxUrl));
      if (idxRes.ok) {
        const entries = (await idxRes.json()) as SearchEntry[];
        const matches = filterSearchEntries(entries, url.searchParams.get("q") ?? "");
        return new Response(JSON.stringify(matches), {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "public, max-age=300, stale-while-revalidate=86400",
          },
        });
      }
    }

    // Content negotiation for AI agents: `Accept: text/markdown` on content & docs pages -> `.md` mirror
    const mdTarget = MARKDOWN_ROUTES[url.pathname] ?? resolveDocsMarkdownPath(url.pathname);
    if (mdTarget && accept.includes("text/markdown")) {
      const mdUrl = new URL(mdTarget, url.origin);
      const mdRes = await env.ASSETS.fetch(new Request(mdUrl, request));
      if (mdRes.ok) {
        const headers = new Headers(mdRes.headers);
        headers.set("Content-Type", "text/markdown; charset=utf-8");
        headers.set("Vary", "Accept");
        headers.set("Access-Control-Allow-Origin", "*");
        headers.set("Cache-Control", "public, max-age=300, stale-while-revalidate=86400");
        return new Response(mdRes.body, { status: mdRes.status, headers });
      }
    }

    // Avoid `307` trailing-slash round-trips on `/docs` and `/docs/<slug>` HTML paths by
    // resolving directly to the trailing-slash asset URL before invoking `env.ASSETS.fetch`.
    const isDocsHtmlPath =
      isRead &&
      (url.pathname === "/docs" ||
        (url.pathname.startsWith("/docs/") &&
          !url.pathname.endsWith("/") &&
          !/\.[a-z0-9]+$/i.test(url.pathname)));
    const assetRequest = isDocsHtmlPath
      ? new Request(new URL(`${url.pathname}/${url.search}`, url.origin), request)
      : request;

    const res = await env.ASSETS.fetch(assetRequest);

    if (res.status === 404) {
      if (accept.includes("text/markdown")) {
        return new Response(notFoundMarkdown(url.pathname), {
          status: 404,
          headers: {
            "Content-Type": "text/markdown; charset=utf-8",
            Vary: "Accept",
            "Access-Control-Allow-Origin": "*",
          },
        });
      }
      return withPageSecurityHeaders(
        request,
        new Response(
          `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>404 | Interleaf</title><link rel="icon" type="image/svg+xml" href="/favicon.svg"><link rel="shortcut icon" href="/favicon.ico"><link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png"></head><body style="max-width:600px;margin:48px auto;font-family:Georgia,serif;padding:0 24px"><h1>404 — Not Found</h1><p>The path <code>${escapeHtml(url.pathname)}</code> does not exist.</p><ul><li><a href="/">Interleaf Reader</a></li><li><a href="/docs">Interleaf Docs</a></li><li><a href="/about">About</a></li><li><a href="/llms.txt">llms.txt</a></li><li><a href="/SPEC.md">SPEC.md</a></li><li><a href="/sitemap.xml">sitemap.xml</a></li></ul></body></html>`,
          {
            status: 404,
            headers: { "Content-Type": "text/html; charset=utf-8", Vary: "Accept" },
          },
        ),
      );
    }

    if (mdTarget) {
      const headers = new Headers(res.headers);
      headers.set("Vary", "Accept");
      if (
        url.pathname === "/" ||
        url.pathname === "/index.html" ||
        url.pathname === "/docs" ||
        url.pathname.startsWith("/docs/")
      ) {
        headers.set("Cache-Control", "public, max-age=0, must-revalidate");
      }
      if (url.pathname === "/" || url.pathname === "/index.html") {
        headers.append("Link", '</openapi.json>; rel="service-desc"; type="application/openapi+json"');
        headers.append("Link", '</.well-known/oauth-protected-resource>; rel="oauth-protected-resource"');
        headers.append("Link", '</.well-known/agent-skills/index.json>; rel="agent-skills"');
      }
      return withPageSecurityHeaders(request, new Response(res.body, { status: res.status, headers }));
    }
    if (url.pathname === "/docs/search.json" && res.ok) {
      const headers = new Headers(res.headers);
      headers.set("Cache-Control", "public, max-age=300, stale-while-revalidate=86400");
      return withPageSecurityHeaders(request, new Response(res.body, { status: res.status, headers }));
    }
    return withPageSecurityHeaders(request, res);
  },

  async scheduled(
    _controller: unknown,
    env: Env,
    ctx: { waitUntil(p: Promise<unknown>): void },
  ): Promise<void> {
    if (env.DB) {
      ctx.waitUntil(pruneAuthDirectory(env.DB, Date.now()));
    }
    if (env.BLOOD_QL_DO) {
      const stub = env.BLOOD_QL_DO.get(env.BLOOD_QL_DO.idFromName("primary"));
      ctx.waitUntil(stub.fetch(new Request("https://blood-ql.internal/health")).catch(() => {}));
    }
  },
};
