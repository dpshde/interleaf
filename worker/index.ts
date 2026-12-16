interface AssetsBinding {
  fetch(request: Request | string): Promise<Response>;
}

interface Env {
  ASSETS: AssetsBinding;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GITHUB_APP_SLUG?: string;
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

const EXTRA_VIEW_SPA_ROUTES = new Set(["/graph", "/graph/", "/preview/graph", "/preview/graph/"]);

const MARKDOWN_ROUTES: Readonly<Record<string, string>> = {
  "/": "/index.md",
  "/index.html": "/index.md",
  "/about": "/about.md",
  "/about/": "/about.md",
  "/contact": "/contact.md",
  "/contact/": "/contact.md",
  "/privacy": "/privacy.md",
  "/privacy/": "/privacy.md",
};

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const accept = request.headers.get("accept") ?? "";

    // Stateless Single-Repo GitHub App OAuth exchange & refresh (zero server DB or stored user data)
    if (url.pathname.startsWith("/api/github/")) {
      return handleGitHubApi(request, url, env);
    }

    // Optional extra UI views (`/graph` and legacy `/preview/graph`) — serves the SPA shell cleanly
    if (EXTRA_VIEW_SPA_ROUTES.has(url.pathname)) {
      if (accept.includes("text/markdown")) {
        return new Response(
          `# Interleaf Graph View (Optional Extra View)\n\nInteractive browser view at \`/graph\` visualizing \`.leaf\` cross-references (\`flowchart\`) and study version history (\`gitGraph\`) via \`pele\` (pele.run), with clickable node inspection and one-way Mermaid, JSON Canvas (\`.canvas\`), and Git (\`.bundle\`) exports.\n`,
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
      return new Response(indexRes.body, { status: indexRes.status, headers });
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
            "Cache-Control": "public, max-age=300",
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
        return new Response(mdRes.body, { status: mdRes.status, headers });
      }
    }

    const res = await env.ASSETS.fetch(request);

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
      return new Response(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>404 — Interleaf</title></head><body style="max-width:600px;margin:48px auto;font-family:Georgia,serif;padding:0 24px"><h1>404 — Not Found</h1><p>The path <code>${url.pathname}</code> does not exist.</p><ul><li><a href="/">Interleaf Reader</a></li><li><a href="/docs">Interleaf Docs</a></li><li><a href="/about">About</a></li><li><a href="/llms.txt">llms.txt</a></li><li><a href="/SPEC.md">SPEC.md</a></li><li><a href="/sitemap.xml">sitemap.xml</a></li></ul></body></html>`,
        {
          status: 404,
          headers: { "Content-Type": "text/html; charset=utf-8", Vary: "Accept" },
        },
      );
    }

    if (mdTarget) {
      const headers = new Headers(res.headers);
      headers.set("Vary", "Accept");
      return new Response(res.body, { status: res.status, headers });
    }
    return res;
  },
};
