/**
 * Stateless one-shot YouVersion Platform OAuth import proxy (`/api/youversion/*`).
 *
 * Exchanges a PKCE authorization code with `https://<apiHost>/auth/token`,
 * fetches the user's notes (`/v1/notes`), resolves Bible version abbreviations
 * (`/v1/bibles/:id`), and optionally fetches highlights (`/v1/highlights`) for
 * chapters touched by those notes when the `highlights` permission was granted.
 *
 * Zero server-side storage: access tokens, refresh tokens, and imported notes
 * live strictly in request memory and are discarded as soon as the response returns.
 * All `.leaf` conversion happens locally in Rust WASM (`interleaf-import`).
 */

export interface YouVersionEnv {
  YOUVERSION_APP_KEY?: string;
  YOUVERSION_API_HOST?: string;
}

export type YouVersionFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface YouVersionWirePassage {
  readonly bible_id: number;
  readonly passage_id: string;
  readonly version_abbreviation?: string;
}

export interface YouVersionWireNote {
  readonly id: string;
  readonly title?: string | null;
  readonly content: string;
  readonly color?: string | null;
  readonly passage?: YouVersionWirePassage | null;
  readonly language_tag?: string | null;
  readonly tags?: readonly string[] | null;
  readonly status?: string;
  readonly created_dt?: string;
  readonly updated_dt?: string | null;
}

export interface YouVersionWireHighlight {
  readonly bible_id: number;
  readonly passage_id: string;
  readonly color: string;
  readonly version_abbreviation?: string;
}

export interface YouVersionImportStats {
  readonly notes: number;
  readonly notesWithoutPassage: number;
  readonly highlights: number;
  readonly chaptersChecked: number;
  readonly pages: number;
  readonly truncated: boolean;
  readonly highlightsGranted: boolean;
  readonly translations: readonly string[];
}

export interface YouVersionImportResponse {
  readonly source: "youversion-platform";
  readonly user: { readonly name: string | null };
  readonly notes: readonly YouVersionWireNote[];
  readonly highlights: readonly YouVersionWireHighlight[];
  readonly stats: YouVersionImportStats;
  readonly warnings: readonly string[];
}

interface YouVersionTokenResponse {
  access_token?: string;
  refresh_token?: string;
  id_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
  error?: string;
  error_description?: string;
}

const DEFAULT_API_HOST = "api.youversion.com";
const NOTE_PAGE_SIZE = 99;
const MAX_NOTE_PAGES = 50;
const MAX_HIGHLIGHT_CHAPTERS = 40;
const MAX_VERSION_LOOKUPS = 16;
const HIGHLIGHT_BATCH_SIZE = 6;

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

export function sanitizeYouVersionApiHost(raw: string | undefined): string {
  const cleaned = (raw ?? "")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");
  if (!cleaned || !/^[a-z0-9.-]+(?::\d+)?$/i.test(cleaned)) {
    return DEFAULT_API_HOST;
  }
  return cleaned;
}

/**
 * Extracts a chapter-scoped USFM key (e.g. `"JHN.3"`) from a YouVersion
 * `passage_id` (`"JHN.3.16"`, `"JHN.3.16-18"`, or `"JHN.3.16+JHN.3.18"`).
 * Pure string slicing for YouVersion API query parameters.
 */
export function extractChapterUsfm(passageId: string): string | null {
  const firstPart = passageId.split("+")[0]?.trim() ?? "";
  if (!firstPart) return null;
  const segments = firstPart.split(".");
  if (segments.length < 2) return null;
  const book = segments[0]?.trim().toUpperCase() ?? "";
  const chapter = segments[1]?.split("-")[0]?.trim() ?? "";
  if (!/^[A-Z0-9]{3}$/.test(book) || !/^\d{1,3}$/.test(chapter)) return null;
  return `${book}.${chapter}`;
}

/**
 * Decodes the `name` claim from a JWT `id_token` for display only.
 * Never used for authorization decisions.
 */
export function decodeJwtDisplayName(idToken: string | undefined): string | null {
  if (!idToken) return null;
  const parts = idToken.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    let b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4 !== 0) b64 += "=";
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const parsed = JSON.parse(new TextDecoder("utf-8").decode(bytes)) as Record<string, unknown>;
    const name = typeof parsed.name === "string" ? parsed.name.trim() : "";
    return name || null;
  } catch {
    return null;
  }
}

function normalizeGrantedList(raw: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (val: string) => {
    for (const part of val.split(/[\s,]+/)) {
      const clean = part.trim().toLowerCase();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
  };
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === "string") push(item);
    }
  } else if (typeof raw === "string") {
    push(raw);
  }
  return out;
}

function asPositiveInt(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

function parseWireNote(raw: unknown): YouVersionWireNote | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" ? obj.id.trim() : "";
  const content = typeof obj.content === "string" ? obj.content : "";
  if (!id) return null;

  let passage: YouVersionWirePassage | null = null;
  if (obj.passage && typeof obj.passage === "object") {
    const p = obj.passage as Record<string, unknown>;
    const bibleId = asPositiveInt(p.bible_id ?? p.version_id);
    const passageId = typeof p.passage_id === "string" ? p.passage_id.trim() : "";
    if (bibleId && passageId) {
      passage = { bible_id: bibleId, passage_id: passageId };
    }
  }

  const tags = Array.isArray(obj.tags)
    ? obj.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
    : null;

  return {
    id,
    title: typeof obj.title === "string" ? obj.title : null,
    content,
    color: typeof obj.color === "string" && /^[0-9a-f]{6}$/i.test(obj.color.trim()) ? obj.color.trim().toLowerCase() : null,
    passage,
    language_tag: typeof obj.language_tag === "string" ? obj.language_tag : null,
    tags,
    status: typeof obj.status === "string" ? obj.status : undefined,
    created_dt: typeof obj.created_dt === "string" ? obj.created_dt : undefined,
    updated_dt: typeof obj.updated_dt === "string" ? obj.updated_dt : null,
  };
}

function parseWireHighlight(raw: unknown): YouVersionWireHighlight | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const bibleId = asPositiveInt(obj.bible_id ?? obj.version_id);
  const passageId = typeof obj.passage_id === "string" ? obj.passage_id.trim() : "";
  const color = typeof obj.color === "string" ? obj.color.trim().toLowerCase() : "";
  if (!bibleId || !passageId || !/^[0-9a-f]{6}$/.test(color)) return null;
  return { bible_id: bibleId, passage_id: passageId, color };
}

function apiHeaders(appKey: string, accessToken: string): Record<string, string> {
  return {
    Accept: "application/json",
    Authorization: `Bearer ${accessToken}`,
    "X-YVP-App-Key": appKey,
    "User-Agent": "Interleaf-YouVersion-Import",
  };
}

async function resolveBibleAbbreviations(
  bibleIds: readonly number[],
  apiHost: string,
  appKey: string,
  accessToken: string,
  fetchImpl: YouVersionFetch,
): Promise<Map<number, string>> {
  const map = new Map<number, string>();
  const uniqueIds = bibleIds.slice(0, MAX_VERSION_LOOKUPS);
  await Promise.all(
    uniqueIds.map(async (id) => {
      try {
        const res = await fetchImpl(`https://${apiHost}/v1/bibles/${id}`, {
          method: "GET",
          headers: apiHeaders(appKey, accessToken),
        });
        if (!res.ok) return;
        const body = (await res.json()) as Record<string, unknown>;
        const abbr =
          (typeof body.localized_abbreviation === "string" && body.localized_abbreviation.trim()) ||
          (typeof body.abbreviation === "string" && body.abbreviation.trim()) ||
          "";
        if (abbr) map.set(id, abbr.toUpperCase());
      } catch {
        // Non-fatal: notes/highlights still import cleanly without version abbreviations.
      }
    }),
  );
  return map;
}

export async function handleYouVersionApi(
  request: Request,
  url: URL,
  env: YouVersionEnv,
  fetchImpl: YouVersionFetch = fetch,
): Promise<Response> {
  const appKey = env.YOUVERSION_APP_KEY?.trim() ?? "";
  const apiHost = sanitizeYouVersionApiHost(env.YOUVERSION_API_HOST);

  if (url.pathname === "/api/youversion/config" && request.method === "GET") {
    const enabled = appKey.length > 0;
    return noStoreJson({
      enabled,
      appKey: enabled ? appKey : null,
      apiHost,
    });
  }

  if (url.pathname !== "/api/youversion/import") {
    return noStoreJson({ error: "Unknown YouVersion import endpoint." }, 404);
  }
  if (request.method !== "POST") {
    return noStoreJson({ error: "Method not allowed." }, 405);
  }
  if (!isSameOriginPost(request, url)) {
    return noStoreJson({ error: "Cross-origin YouVersion import requests are not allowed." }, 403);
  }
  if (!appKey) {
    return noStoreJson(
      {
        error:
          "YouVersion OAuth is not configured on this server yet (missing YOUVERSION_APP_KEY). Paste or upload a YouVersion export instead.",
      },
      503,
    );
  }

  let payload: Record<string, unknown>;
  try {
    payload = (await request.json()) as Record<string, unknown>;
  } catch {
    return noStoreJson({ error: "Invalid JSON request body." }, 400);
  }

  const code = typeof payload.code === "string" ? payload.code.trim() : "";
  const codeVerifier = typeof payload.codeVerifier === "string" ? payload.codeVerifier.trim() : "";
  const redirectUri = typeof payload.redirectUri === "string" ? payload.redirectUri.trim() : "";
  if (!code || !codeVerifier || !redirectUri) {
    return noStoreJson({ error: "Missing required PKCE authorization parameters." }, 400);
  }
  if (!redirectUri.startsWith(`${url.origin}/`) && redirectUri !== url.origin) {
    return noStoreJson({ error: "Redirect URI must belong to this origin." }, 400);
  }

  // 1. Exchange PKCE authorization code for a short-lived access token (never stored)
  const tokenForm = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    client_id: appKey,
    code_verifier: codeVerifier,
  });

  let tokenRes: Response;
  try {
    tokenRes = await fetchImpl(`https://${apiHost}/auth/token`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "Interleaf-YouVersion-Import",
      },
      body: tokenForm.toString(),
    });
  } catch {
    return noStoreJson(
      { error: "Could not reach YouVersion to complete sign-in. Check your connection and retry." },
      502,
    );
  }

  let tokenData: YouVersionTokenResponse;
  try {
    tokenData = (await tokenRes.json()) as YouVersionTokenResponse;
  } catch {
    return noStoreJson({ error: "YouVersion returned an unexpected response during sign-in." }, 502);
  }

  if (!tokenRes.ok || tokenData.error || !tokenData.access_token) {
    const msg =
      tokenData.error_description ||
      tokenData.error ||
      `YouVersion rejected the sign-in request (${tokenRes.status}). Try connecting again.`;
    return noStoreJson({ error: msg }, 400);
  }

  const accessToken = tokenData.access_token;
  const userName = decodeJwtDisplayName(tokenData.id_token);
  const grantedSet = new Set<string>([
    ...normalizeGrantedList(payload.grantedPermissions),
    ...normalizeGrantedList(tokenData.scope),
  ]);
  const highlightsGranted = grantedSet.has("highlights") || grantedSet.has("read_highlights");

  const warnings: string[] = [];
  const rawNotes: YouVersionWireNote[] = [];
  let pages = 0;
  let truncated = false;
  let pageToken: string | null = null;
  let notesAccessDenied = false;

  // 2. Paginate all notes via GET /v1/notes
  while (pages < MAX_NOTE_PAGES) {
    const query = new URLSearchParams({ page_size: String(NOTE_PAGE_SIZE) });
    if (pageToken) query.set("page_token", pageToken);

    let notesRes: Response;
    try {
      notesRes = await fetchImpl(`https://${apiHost}/v1/notes?${query.toString()}`, {
        method: "GET",
        headers: apiHeaders(appKey, accessToken),
      });
    } catch {
      warnings.push("Connection interrupted while paging YouVersion notes.");
      break;
    }

    if (notesRes.status === 204) {
      pages += 1;
      break;
    }
    if (notesRes.status === 403) {
      notesAccessDenied = true;
      warnings.push("YouVersion did not grant notes access for this import.");
      break;
    }
    if (!notesRes.ok) {
      return noStoreJson(
        { error: `YouVersion Notes API returned HTTP ${notesRes.status}. Try again in a moment.` },
        502,
      );
    }

    let pageBody: { data?: unknown; next_page_token?: unknown };
    try {
      pageBody = (await notesRes.json()) as { data?: unknown; next_page_token?: unknown };
    } catch {
      warnings.push("Skipped an unreadable YouVersion notes page.");
      break;
    }

    pages += 1;
    if (Array.isArray(pageBody.data)) {
      for (const item of pageBody.data) {
        const parsed = parseWireNote(item);
        if (parsed) rawNotes.push(parsed);
      }
    }

    const next = typeof pageBody.next_page_token === "string" && pageBody.next_page_token.trim()
      ? pageBody.next_page_token.trim()
      : null;
    if (!next) break;
    pageToken = next;
    if (pages >= MAX_NOTE_PAGES) {
      truncated = true;
      warnings.push(`Stopped after ${MAX_NOTE_PAGES} pages (${rawNotes.length} notes) to stay within request limits.`);
    }
  }

  // 3. Fetch highlights for every unique (bible_id, chapter) referenced by notes when permitted
  const chapterScopes: Array<{ bibleId: number; chapterUsfm: string }> = [];
  const seenChapters = new Set<string>();
  for (const note of rawNotes) {
    if (!note.passage) continue;
    const chapterUsfm = extractChapterUsfm(note.passage.passage_id);
    if (!chapterUsfm) continue;
    const key = `${note.passage.bible_id}:${chapterUsfm}`;
    if (!seenChapters.has(key)) {
      seenChapters.add(key);
      chapterScopes.push({ bibleId: note.passage.bible_id, chapterUsfm });
    }
  }

  const rawHighlights: YouVersionWireHighlight[] = [];
  const seenHighlightKeys = new Set<string>();
  let chaptersChecked = 0;

  if (highlightsGranted && chapterScopes.length > 0) {
    const cappedScopes = chapterScopes.slice(0, MAX_HIGHLIGHT_CHAPTERS);
    let highlightsDenied = false;

    for (let i = 0; i < cappedScopes.length && !highlightsDenied; i += HIGHLIGHT_BATCH_SIZE) {
      const batch = cappedScopes.slice(i, i + HIGHLIGHT_BATCH_SIZE);
      const results = await Promise.all(
        batch.map(async ({ bibleId, chapterUsfm }) => {
          try {
            const qs = new URLSearchParams({
              bible_id: String(bibleId),
              passage_id: chapterUsfm,
            });
            const res = await fetchImpl(`https://${apiHost}/v1/highlights?${qs.toString()}`, {
              method: "GET",
              headers: apiHeaders(appKey, accessToken),
            });
            if (res.status === 403) return { denied: true as const, items: [] as YouVersionWireHighlight[] };
            if (res.status === 204 || res.status === 404 || !res.ok) {
              return { denied: false as const, items: [] as YouVersionWireHighlight[] };
            }
            const body = (await res.json()) as { data?: unknown };
            const items: YouVersionWireHighlight[] = [];
            if (Array.isArray(body.data)) {
              for (const entry of body.data) {
                const parsed = parseWireHighlight(entry);
                if (parsed) items.push(parsed);
              }
            }
            return { denied: false as const, items };
          } catch {
            return { denied: false as const, items: [] as YouVersionWireHighlight[] };
          }
        }),
      );

      for (const r of results) {
        if (r.denied) {
          highlightsDenied = true;
          warnings.push("YouVersion did not grant highlights permission for chapter highlight lookup.");
          break;
        }
        chaptersChecked += 1;
        for (const hl of r.items) {
          const dedupeKey = `${hl.bible_id}:${hl.passage_id}:${hl.color}`;
          if (!seenHighlightKeys.has(dedupeKey)) {
            seenHighlightKeys.add(dedupeKey);
            rawHighlights.push(hl);
          }
        }
      }
    }

    if (chapterScopes.length > MAX_HIGHLIGHT_CHAPTERS) {
      warnings.push(
        `Checked highlights across the first ${MAX_HIGHLIGHT_CHAPTERS} of ${chapterScopes.length} noted chapters.`,
      );
    }
  } else if (highlightsGranted && chapterScopes.length === 0 && !notesAccessDenied) {
    warnings.push(
      "YouVersion's Highlights API requires a chapter and translation per lookup, so standalone highlights without notes cannot be listed in bulk yet.",
    );
  }

  // 4. Resolve unique Bible IDs to human translation codes (NIV, ESV, NLT, etc.)
  const bibleIdSet = new Set<number>();
  for (const n of rawNotes) {
    if (n.passage) bibleIdSet.add(n.passage.bible_id);
  }
  for (const h of rawHighlights) {
    bibleIdSet.add(h.bible_id);
  }
  const versionMap = bibleIdSet.size > 0
    ? await resolveBibleAbbreviations([...bibleIdSet], apiHost, appKey, accessToken, fetchImpl)
    : new Map<number, string>();

  const enrichedNotes: YouVersionWireNote[] = rawNotes.map((n) => {
    if (!n.passage) return n;
    const abbr = versionMap.get(n.passage.bible_id);
    if (!abbr) return n;
    return {
      ...n,
      passage: {
        ...n.passage,
        version_abbreviation: abbr,
      },
    };
  });

  const enrichedHighlights: YouVersionWireHighlight[] = rawHighlights.map((h) => {
    const abbr = versionMap.get(h.bible_id);
    return abbr ? { ...h, version_abbreviation: abbr } : h;
  });

  const notesWithoutPassage = enrichedNotes.filter((n) => !n.passage).length;
  const translations = Array.from(new Set(versionMap.values())).sort();
  if (notesWithoutPassage > 0) {
    warnings.push(
      `${notesWithoutPassage} YouVersion ${notesWithoutPassage === 1 ? "note had" : "notes had"} no attached verse reference and ${notesWithoutPassage === 1 ? "was" : "were"} skipped during .leaf conversion.`,
    );
  }

  const responsePayload: YouVersionImportResponse = {
    source: "youversion-platform",
    user: { name: userName },
    notes: enrichedNotes,
    highlights: enrichedHighlights,
    stats: {
      notes: enrichedNotes.length,
      notesWithoutPassage,
      highlights: enrichedHighlights.length,
      chaptersChecked,
      pages,
      truncated,
      highlightsGranted,
      translations,
    },
    warnings,
  };

  return noStoreJson(responsePayload, 200);
}
