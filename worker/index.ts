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
- [LLM Site Index](/llms.txt)
- [Formal Specification (SPEC.md)](/SPEC.md)
- [Agent Skill (SKILL.md)](/skills/interleaf/SKILL.md)
- [XML Sitemap](/sitemap.xml)
`;
}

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

    // Content negotiation for AI agents: `Accept: text/markdown` on content pages -> `.md` mirror
    const mdTarget = MARKDOWN_ROUTES[url.pathname];
    if (mdTarget && accept.includes("text/markdown")) {
      const mdUrl = new URL(mdTarget, url.origin);
      const mdRes = await env.ASSETS.fetch(new Request(mdUrl, request));
      const headers = new Headers(mdRes.headers);
      headers.set("Content-Type", "text/markdown; charset=utf-8");
      headers.set("Vary", "Accept");
      headers.set("Access-Control-Allow-Origin", "*");
      return new Response(mdRes.body, { status: mdRes.status, headers });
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
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>404 — Interleaf</title></head><body style="max-width:600px;margin:48px auto;font-family:Georgia,serif;padding:0 24px"><h1>404 — Not Found</h1><p>The path <code>${url.pathname}</code> does not exist.</p><ul><li><a href="/">Interleaf Home</a></li><li><a href="/about">About</a></li><li><a href="/llms.txt">llms.txt</a></li><li><a href="/SPEC.md">SPEC.md</a></li><li><a href="/sitemap.xml">sitemap.xml</a></li></ul></body></html>`,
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
