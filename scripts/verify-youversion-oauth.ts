/**
 * Deterministic end-to-end verification of the stateless YouVersion OAuth import:
 *   1. Client PKCE authorization URL & strict scope vs requested_permissions split
 *   2. Two-hop callback state machine (Hop 1 -> /auth/callback, Hop 2 -> ready, rb_auth isolation)
 *   3. Worker `/api/youversion/config` + `/api/youversion/import` (token exchange, multi-page notes,
 *      chapter highlights lookup, Bible version abbreviation lookup, zero-storage security guards)
 *   4. Rust WASM `importToLeaf` conversion of the returned YouVersion Platform JSON into valid `.leaf`
 */

import { initInterleafWasm } from "../src/core/wasm-bridge";
import { importToLeaf } from "../src/core/importers";
import { parseDocument } from "../src/core/parser";
import {
  YOUVERSION_PKCE_STORAGE_KEY,
  buildYouVersionAuthorizeUrl,
  formatYouVersionImportJson,
  handleEarlyYouVersionHandoff,
  inspectYouVersionOAuthCallback,
  parseGrantedPermissions,
  stripYouVersionCallbackParams,
  summarizeYouVersionImport,
  type StorageLike,
} from "../src/core/youversion-import";
import {
  decodeJwtDisplayName,
  extractChapterUsfm,
  handleYouVersionApi,
  sanitizeYouVersionApiHost,
  type YouVersionImportResponse,
} from "../worker/youversion";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

function makeMemoryStorage(): StorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

function makeFakeJwt(payload: Record<string, unknown>): string {
  const b64u = (obj: unknown) =>
    Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");
  return `${b64u({ alg: "RS256", typ: "JWT" })}.${b64u(payload)}.sig`;
}

async function run(): Promise<void> {
  await initInterleafWasm();

  // 1. Authorize URL & scope/permission separation
  const authUrl = new URL(
    buildYouVersionAuthorizeUrl({
      appKey: "app_test_123",
      apiHost: "api.youversion.com",
      redirectUri: "https://interleaf.bible/landing/",
      state: "st_abc",
      nonce: "nc_xyz",
      codeChallenge: "cc_123",
    }),
  );
  assert(authUrl.origin === "https://api.youversion.com", "auth host");
  assert(authUrl.pathname === "/auth/authorize", "auth path");
  assert(authUrl.searchParams.get("redirect_uri") === "https://interleaf.bible/landing", "strips trailing slash");
  assert(authUrl.searchParams.get("code_challenge_method") === "S256", "S256 PKCE");
  const scopes = (authUrl.searchParams.get("scope") ?? "").split(" ");
  assert(scopes.includes("openid") && scopes.includes("read_notes") && scopes.includes("write_notes"), "notes scopes");
  assert(!scopes.includes("highlights"), "highlights MUST NOT be passed as an OAuth scope");
  assert(authUrl.searchParams.get("requested_permissions") === "highlights", "highlights sent via requested_permissions");

  // 2. parseGrantedPermissions supports bare, bracket, and indexed variants
  const gp = parseGrantedPermissions(
    new URLSearchParams("granted_permissions[]=highlights&granted_permissions=highlights,bibles&granted_permissions[0]=votd"),
  );
  assert(gp.join(",") === "highlights,bibles,votd", `unexpected grants: ${gp.join(",")}`);

  // 3. Two-hop callback state machine & isolation from route.bible OAuth
  const storage = makeMemoryStorage();
  storage.setItem(
    YOUVERSION_PKCE_STORAGE_KEY,
    JSON.stringify({
      codeVerifier: "verifier_secret_value",
      state: "yv_state_42",
      redirectUri: "https://interleaf.bible",
      returnPath: "/landing",
      apiHost: "api.youversion.com",
      grantedPermissions: [],
      createdAt: 1_000_000,
    }),
  );

  // Early handoff on `/` during Hop 1 redirects immediately to YouVersion /auth/callback
  let earlyNavUrl: string | null = null;
  const abortedOnHop1 = handleEarlyYouVersionHandoff({
    pathname: "/",
    search: "?state=yv_state_42&granted_permissions[]=highlights",
    storage,
    navigate: (u) => {
      earlyNavUrl = u;
    },
    nowMs: 1_001_000,
  });
  assert(abortedOnHop1 === true, "early handoff aborts boot on Hop 1");
  assert(
    earlyNavUrl !== null && String(earlyNavUrl).startsWith("https://api.youversion.com/auth/callback?"),
    `early handoff hop1 target: ${earlyNavUrl}`,
  );

  // Early handoff on `/` during Hop 2 rewrites URL to `/landing?...#portability` without consuming PKCE state
  let earlyReplacedUrl: string | null = null;
  const abortedOnHop2 = handleEarlyYouVersionHandoff({
    pathname: "/",
    search: "?code=auth_code_99&state=yv_state_42",
    storage,
    replaceUrl: (u) => {
      earlyReplacedUrl = u;
    },
    nowMs: 1_002_000,
  });
  assert(abortedOnHop2 === false, "early handoff continues boot on Hop 2");
  assert(
    earlyReplacedUrl === "/landing?code=auth_code_99&state=yv_state_42#portability",
    `early handoff hop2 rewrite: ${earlyReplacedUrl}`,
  );
  assert(storage.getItem(YOUVERSION_PKCE_STORAGE_KEY) !== null, "early handoff preserves PKCE state for Landing");

  // Must ignore route.bible OAuth callbacks even if state collides
  const rbIgnored = inspectYouVersionOAuthCallback("?rb_auth=1&code=foo&state=yv_state_42", storage, 1_001_000);
  assert(rbIgnored.kind === "none", "must ignore rb_auth=1 callbacks");

  // Must ignore mismatched state
  const otherState = inspectYouVersionOAuthCallback("?state=someone_else", storage, 1_001_000);
  assert(otherState.kind === "none", "must ignore unrelated state");

  // Hop 1: ?state=...&granted_permissions[]=highlights (no code) -> top-level redirect to /auth/callback
  const hop1 = inspectYouVersionOAuthCallback(
    "?state=yv_state_42&granted_permissions[]=highlights",
    storage,
    1_001_000,
  );
  assert(hop1.kind === "hop1_redirect", `expected hop1_redirect, got ${hop1.kind}`);
  const hop1Url = new URL(hop1.url);
  assert(hop1Url.origin === "https://api.youversion.com" && hop1Url.pathname === "/auth/callback", "hop1 target");
  assert(hop1Url.searchParams.get("state") === "yv_state_42", "hop1 preserves state");

  // Hop 2: ?code=auth_code_99&state=yv_state_42 -> ready + clears storage + preserves stashed grants
  const hop2 = inspectYouVersionOAuthCallback("?code=auth_code_99&state=yv_state_42", storage, 1_002_000);
  assert(hop2.kind === "ready", `expected ready, got ${hop2.kind}`);
  assert(hop2.code === "auth_code_99", "hop2 code");
  assert(hop2.codeVerifier === "verifier_secret_value", "hop2 verifier");
  assert(hop2.grantedPermissions.includes("highlights"), "hop2 retains stashed hop1 grants");
  assert(storage.getItem(YOUVERSION_PKCE_STORAGE_KEY) === null, "PKCE state cleared after hop2");

  // Strip callback params cleanly
  const cleaned = stripYouVersionCallbackParams(
    "/landing",
    "?code=abc&state=yv_state_42&granted_permissions[]=highlights&keep=1",
    "#portability",
  );
  assert(cleaned === "/landing?keep=1#portability", `unexpected cleaned URL: ${cleaned}`);

  // Helper sanity
  assert(extractChapterUsfm("JHN.3.16+JHN.3.18") === "JHN.3", "chapter extract");
  assert(sanitizeYouVersionApiHost("https://api.youversion.com/") === "api.youversion.com", "host sanitize");
  assert(decodeJwtDisplayName(makeFakeJwt({ name: "Dylan Shade" })) === "Dylan Shade", "JWT name decode");

  // 4. Worker config & security guards
  const uncfgRes = await handleYouVersionApi(
    new Request("https://interleaf.bible/api/youversion/config", { method: "GET" }),
    new URL("https://interleaf.bible/api/youversion/config"),
    {},
  );
  const uncfg = (await uncfgRes.json()) as { enabled: boolean; appKey: string | null };
  assert(uncfg.enabled === false && uncfg.appKey === null, "unconfigured config");

  const crossOriginRes = await handleYouVersionApi(
    new Request("https://interleaf.bible/api/youversion/import", {
      method: "POST",
      headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
      body: JSON.stringify({ code: "x", codeVerifier: "y", redirectUri: "https://interleaf.bible/landing" }),
    }),
    new URL("https://interleaf.bible/api/youversion/import"),
    { YOUVERSION_APP_KEY: "app_test_123" },
  );
  assert(crossOriginRes.status === 403, `expected 403 for cross-origin POST, got ${crossOriginRes.status}`);

  // 5. Full Worker import round-trip with mocked YouVersion Platform API
  const seenCalls: string[] = [];
  const mockFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const reqUrl = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    seenCalls.push(`${init?.method ?? "GET"} ${reqUrl.pathname}${reqUrl.search}`);

    if (reqUrl.pathname === "/auth/token") {
      const form = new URLSearchParams(String(init?.body ?? ""));
      assert(form.get("client_id") === "app_test_123", "token client_id");
      assert(form.get("code") === "auth_code_99", "token code");
      assert(form.get("code_verifier") === "verifier_secret_value", "token verifier");
      return new Response(
        JSON.stringify({
          access_token: "yv_tok_ephemeral",
          id_token: makeFakeJwt({ sub: "u_1", name: "Dylan Shade" }),
          scope: "openid profile read_notes write_notes",
          expires_in: 3600,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    const headers = new Headers(init?.headers);
    assert(headers.get("X-YVP-App-Key") === "app_test_123", "X-YVP-App-Key attached");
    assert(headers.get("Authorization") === "Bearer yv_tok_ephemeral", "Bearer token attached");

    if (reqUrl.pathname === "/v1/notes") {
      const pt = reqUrl.searchParams.get("page_token");
      if (!pt) {
        // Page 1: empty page with continuation token (valid per YouVersion Notes API)
        return new Response(JSON.stringify({ data: [], next_page_token: "p2" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          data: [
            {
              id: "n1",
              title: "Gospel anchor",
              content: "Active covenant love.",
              color: "44aa44",
              passage: { bible_id: 111, passage_id: "JHN.3.16+JHN.3.17" },
              tags: ["grace"],
              status: "private",
              created_dt: "2026-03-14T15:00:00Z",
            },
            {
              id: "n2",
              title: null,
              content: "No condemnation and all things for good.",
              color: null,
              passage: { bible_id: 59, passage_id: "ROM.8.1+ROM.8.28" },
              tags: ["romans"],
              status: "private",
              created_dt: "2026-04-02T10:00:00Z",
            },
          ],
          next_page_token: null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    if (reqUrl.pathname === "/v1/highlights") {
      const bibleId = reqUrl.searchParams.get("bible_id");
      const passageId = reqUrl.searchParams.get("passage_id");
      if (bibleId === "111" && passageId === "JHN.3") {
        return new Response(
          JSON.stringify({
            data: [{ bible_id: 111, passage_id: "JHN.3.18", color: "00d6ff" }],
            next_page_token: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(null, { status: 204 });
    }

    if (reqUrl.pathname === "/v1/bibles/111") {
      return new Response(JSON.stringify({ id: 111, abbreviation: "NIV" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (reqUrl.pathname === "/v1/bibles/59") {
      return new Response(JSON.stringify({ id: 59, abbreviation: "ESV" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    return new Response("Not Found", { status: 404 });
  };

  const importRes = await handleYouVersionApi(
    new Request("https://interleaf.bible/api/youversion/import", {
      method: "POST",
      headers: { Origin: "https://interleaf.bible", "Content-Type": "application/json" },
      body: JSON.stringify({
        code: "auth_code_99",
        codeVerifier: "verifier_secret_value",
        redirectUri: "https://interleaf.bible/landing",
        grantedPermissions: ["highlights"],
      }),
    }),
    new URL("https://interleaf.bible/api/youversion/import"),
    { YOUVERSION_APP_KEY: "app_test_123" },
    mockFetch,
  );
  assert(importRes.status === 200, `import status ${importRes.status}`);
  assert(importRes.headers.get("Cache-Control") === "no-store", "no-store cache control");
  const payload = (await importRes.json()) as YouVersionImportResponse;
  assert(payload.user.name === "Dylan Shade", "decoded user name");
  assert(payload.stats.notes === 2 && payload.stats.pages === 2, "paged notes count");
  assert(payload.stats.highlights === 1 && payload.stats.chaptersChecked === 2, "chapter highlights count");
  assert(payload.notes[0]?.passage?.version_abbreviation === "NIV", "resolved NIV abbr");
  assert(payload.notes[1]?.passage?.version_abbreviation === "ESV", "resolved ESV abbr");
  assert(payload.highlights[0]?.version_abbreviation === "NIV", "resolved highlight NIV abbr");
  assert(payload.stats.notesWithoutPassage === 0, "notesWithoutPassage count");
  assert(payload.stats.translations.join(",") === "ESV,NIV", `translations: ${payload.stats.translations.join(",")}`);

  const summary = summarizeYouVersionImport(payload);
  assert(summary.headline.includes("Found 2 notes and 1 highlight in YouVersion for Dylan Shade"), `headline: ${summary.headline}`);
  assert(summary.details.some((d) => d.includes("Translations resolved: ESV, NIV")), "summary includes translations");
  assert(summary.details.some((d) => d.includes("Access token discarded")), "summary confirms token discard");

  // 6. Pipe formatted payload through Rust WASM importer -> valid `.leaf`
  const jsonText = formatYouVersionImportJson(payload);
  const converted = importToLeaf(jsonText, {
    format: "auto",
    filename: "youversion-account.json",
    by: "human:dylan",
  });
  assert(converted.format === "youversion", `expected youversion format, got ${converted.format}`);
  assert(converted.importedMarks === 2, `expected 2 marks, got ${converted.importedMarks}\n${converted.source}`);
  assert(converted.importedNotes === 3, `expected 3 notes, got ${converted.importedNotes}\n${converted.source}`);
  assert(converted.source.includes("@JHN.3.16-17"), "collapsed contiguous JHN.3.16-17");
  assert(converted.source.includes("mark green #grace [date 2026-03-14, tr NIV]"), "hex green + NIV");
  assert(converted.source.includes("@JHN.3.18\n  mark blue [tr NIV]"), "chapter highlight imported");
  assert(converted.source.includes("@ROM.8.1") && converted.source.includes("@ROM.8.28"), "non-contiguous ROM refs preserved");
  const parsed = parseDocument(converted.source);
  assert(parsed.diagnostics.filter((d) => d.severity === "error").length === 0, "0 .leaf errors");

  console.log(`YouVersion OAuth import checks passed (${seenCalls.length} mocked API calls, ${converted.importedMarks} marks, ${converted.importedNotes} notes).`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
