interface AssetsBinding {
  fetch(request: Request | string): Promise<Response>;
}

interface Env {
  ASSETS: AssetsBinding;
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

    // Optional extra UI views (`/graph` and legacy `/preview/graph`) — serves the SPA shell cleanly
    if (EXTRA_VIEW_SPA_ROUTES.has(url.pathname)) {
      if (accept.includes("text/markdown")) {
        return new Response(
          `# Interleaf Graph View (Optional Extra View)\n\nInteractive browser view at \`/graph\` visualizing \`.leaf\` cross-references (\`flowchart\`) and study version history (\`gitGraph\`) via \`pele\` (pele.run), with clickable node inspection and one-way Mermaid, JSON Canvas (\`.canvas\`), Graphviz (\`.dot\`), and Git (\`.bundle\`) exports.\n`,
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
