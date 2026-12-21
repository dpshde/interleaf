import fs from "fs";
import path from "path";
import { parseDocument } from "../src/core/parser";
import { groupLoadedSpaces } from "../src/core/leaf-library";
import {
  buildLiveShareUrl,
  deriveLiveLayerIdentity,
  detectIncomingLiveSpaceUrl,
  fetchLiveSpaceFeed,
  normalizeLiveFeedUrl,
} from "../src/core/live-spaces";
import {
  buildShareUrl,
  decodeShareHash,
  encodeShareHash,
  MAX_SHARE_HASH_CHARS,
  sliceLeafByQuery,
} from "../src/core/share";
import { initInterleafWasm } from "../src/core/wasm-bridge";
import { demoStudyProvider } from "../src/demo-provider";

let assertions = 0;

function assert(cond: unknown, msg: string): void {
  assertions++;
  if (!cond) throw new Error(`SHARE CHECK FAIL: ${msg}`);
}

await initInterleafWasm();

const sample = fs.readFileSync(path.resolve("examples/romans-8-study.leaf"), "utf8");

// 1. Full study round-trip (slice -> compress to /s#v1. -> decode -> parse)
const full = sliceLeafByQuery(sample, "", { provider: demoStudyProvider });
assert(full.ok, `full study slice failed: ${full.error}`);
assert(full.artifactCount >= 5, `expected >= 5 artifacts in full study, got ${full.artifactCount}`);
assert(full.chainCount >= 1, "expected chains preserved in full study");
assert(full.ruleCount >= 1, "expected rules preserved in full study");

const fullEncoded = await buildShareUrl(full.leafSource, "https://interleaf.bible");
assert(fullEncoded.url.startsWith("https://interleaf.bible/s#v1."), `expected v1 compressed URL, got ${fullEncoded.url.slice(0, 50)}`);
assert(!fullEncoded.tooLarge, "example study should fit comfortably in a URL hash");
assert(fullEncoded.hashChars < fullEncoded.rawBytes, "deflate-raw should shrink typical .leaf text");

const fullDecoded = await decodeShareHash(fullEncoded.hash);
assert(fullDecoded.ok && fullDecoded.source === full.leafSource, "full study URL round-trip mismatch");
const fullParsed = parseDocument(fullDecoded.source);
assert(
  fullParsed.diagnostics.every((d) => d.severity !== "error"),
  `decoded full study has diagnostics: ${JSON.stringify(fullParsed.diagnostics)}`,
);

// 2. Whole chapter subsection (`Romans 8` and `ROM.8`) — never leaks query syntax
const chSlice = sliceLeafByQuery(sample, "Romans 8", { provider: demoStudyProvider });
assert(chSlice.ok, `chapter slice failed: ${chSlice.error}`);
assert(chSlice.leafSource.includes("@ROM.8"), "chapter slice missing ROM.8 block");
assert(!chSlice.leafSource.includes("@ISA.52.13-53.12"), "chapter slice leaked Isaiah passage");
assert(!chSlice.leafSource.includes("where "), "chapter slice leaked query syntax");
assert(
  parseDocument(chSlice.leafSource).diagnostics.every((d) => d.severity !== "error"),
  "chapter slice must be valid Part I .leaf",
);

// 3. Whole book subsection (`ROM`)
const multiBookSample = `title "Multi-Book Study"
v11n eng
by human:dylan
date 2026-12-17

@GEN.1.1
  note "Creation ex nihilo." #creation

@ROM.1.16
  mark gold "power of God" #gospel [tr BSB]

@ROM.8.1-2
  mark blue "no condemnation" #justification [tr BSB]
  xref <-> ISA.53.5 [rel fulfills, by ai:gemini-4-neon, verified human:dylan 2026-12-16]
  note "Forensic acquittal in Christ." #justification

@ISA.53.5
  note "Pierced for our transgressions." #servant
`;

const bookSlice = sliceLeafByQuery(multiBookSample, "Romans", { provider: demoStudyProvider });
assert(bookSlice.ok, `book slice failed: ${bookSlice.error}`);
assert(bookSlice.bookCount === 1, `expected 1 book in Romans slice, got ${bookSlice.bookCount}`);
assert(bookSlice.leafSource.includes("@ROM.1.16") && bookSlice.leafSource.includes("@ROM.8.1-2"), "book slice missing Romans blocks");
assert(!bookSlice.leafSource.includes("@GEN.1.1") && !bookSlice.leafSource.includes("@ISA.53.5"), "book slice leaked other books");

// 4. Verse text query ("all verses that say this") — matches Romans 8:1 via BSB corpus
const verseQuerySlice = sliceLeafByQuery(
  sample,
  'verses where text ~ "condemnation"',
  {
    provider: demoStudyProvider,
    titleOverride: "No Condemnation Notes",
  },
);
assert(verseQuerySlice.ok, `verse text query slice failed: ${verseQuerySlice.error}`);
assert(verseQuerySlice.leafSource.includes('title "No Condemnation Notes"'), "titleOverride not applied");
assert(verseQuerySlice.leafSource.includes("@ROM.8.1-2"), "verse text query missing ROM.8.1-2");
assert(!verseQuerySlice.leafSource.includes("@ROM\n"), "verse text query should not pull unrelated book-level @ROM block");
assert(!verseQuerySlice.leafSource.includes("@ROM.8\n"), "verse text query should not pull unrelated chapter-level @ROM.8 block");
assert(!verseQuerySlice.leafSource.includes("@ISA.52.13-53.12"), "verse text query leaked Isaiah");
assert(!verseQuerySlice.leafSource.includes("verses where"), "shared .leaf must never expose the query");

const verifiedSlice = sliceLeafByQuery(multiBookSample, 'verses where text ~ "condemnation"', {
  provider: demoStudyProvider,
});
assert(
  verifiedSlice.ok && verifiedSlice.leafSource.includes("verified human:dylan 2026-12-16"),
  "shared .leaf must preserve strict human-AI verification provenance",
);

// 5. Shorthand `#tag` query & structured `notes where` query
const tagSlice = sliceLeafByQuery(multiBookSample, "#servant", { provider: demoStudyProvider });
assert(tagSlice.ok, `tag shorthand slice failed: ${tagSlice.error}`);
assert(tagSlice.leafSource.includes("@ISA.53.5") && !tagSlice.leafSource.includes("@ROM.8.1-2"), "tag slice mismatch");

const noteOnlySlice = sliceLeafByQuery(multiBookSample, "notes where tag = #justification", {
  provider: demoStudyProvider,
});
assert(noteOnlySlice.ok, `notes query slice failed: ${noteOnlySlice.error}`);
assert(noteOnlySlice.artifactCount === 1, `expected 1 note artifact, got ${noteOnlySlice.artifactCount}`);
assert(!noteOnlySlice.leafSource.includes("mark blue"), "notes-only query should not include marks");

// 6. Unmatched query returns clean error (never fabricates fake annotations)
const emptySlice = sliceLeafByQuery(multiBookSample, "notes where tag = #nonexistent", {
  provider: demoStudyProvider,
});
assert(!emptySlice.ok && Boolean(emptySlice.error), "unmatched query should fail cleanly");

// 7. Codec edge cases: v0 fallback, corrupt hashes, oversized flag
const v0Text = 'title "Short"\nv11n eng\nby human:dylan\n\n@JHN.3.16\n  note "Loved the world."\n';
const v0B64 = Buffer.from(v0Text, "utf8").toString("base64url");
const v0Decoded = await decodeShareHash(`#v0.${v0B64}`);
assert(v0Decoded.ok && v0Decoded.source === v0Text, "v0 uncompressed fallback decode failed");

const emptyDecoded = await decodeShareHash("");
assert(!emptyDecoded.ok, "empty hash should fail cleanly");
const badVersion = await decodeShareHash("#v9.abc");
assert(!badVersion.ok, "unknown version should fail cleanly");
const corruptV1 = await decodeShareHash("#v1.not_valid_deflate_payload!!!");
assert(!corruptV1.ok, "corrupt deflate hash should fail cleanly");

// Oversized high-entropy payload triggers tooLarge guard cleanly
const hugeLines: string[] = ['title "Huge"', "v11n eng", "by human:dylan", ""];
for (let i = 0; i < 1200; i++) {
  const token = ((i * 2654435761) >>> 0).toString(36) + ((i * 2246822519) >>> 0).toString(36);
  hugeLines.push(`@PSA.119.${(i % 176) + 1}`);
  hugeLines.push(`  note "Entry ${i} unique-${token} reflection-${token.split("").reverse().join("")}"`);
}
const hugeEncoded = await encodeShareHash(hugeLines.join("\n"));
assert(
  hugeEncoded.tooLarge === (hugeEncoded.hashChars > MAX_SHARE_HASH_CHARS),
  "tooLarge flag must match MAX_SHARE_HASH_CHARS threshold",
);

// 8. Live Spaces open-protocol URL normalization, detection, conditional fetch, and Spaces grouping
{
  const tok = "lf1.u_0123456789abcdefghij01.0123456789abcdef0123456789abcdef";
  const liveNorm = normalizeLiveFeedUrl(`https://example.test/live/${tok}`);
  assert(liveNorm.ok && liveNorm.feedUrl === `https://example.test/live/${tok}.leaf`, "live token URL must normalize to .leaf");
  assert(buildLiveShareUrl(tok, "https://example.test/") === `https://example.test/live/${tok}`, "buildLiveShareUrl format mismatch");

  const ghNorm = normalizeLiveFeedUrl("https://github.com/dpshde/interleaf-library/blob/main/romans.leaf");
  assert(
    ghNorm.ok && ghNorm.feedUrl === "https://raw.githubusercontent.com/dpshde/interleaf-library/main/romans.leaf",
    "GitHub blob link must rewrite to raw.githubusercontent.com",
  );

  const badHttp = normalizeLiveFeedUrl("http://example.com/study.leaf");
  assert(!badHttp.ok, "non-HTTPS non-localhost URL must be rejected");
  const okLocal = normalizeLiveFeedUrl("http://localhost:4179/live/test.leaf");
  assert(okLocal.ok, "localhost HTTP dev URL should be allowed");

  const detPath = detectIncomingLiveSpaceUrl({
    pathname: `/live/${tok}`,
    search: "",
    origin: "https://example.test",
  });
  assert(detPath?.feedUrl === `https://example.test/live/${tok}.leaf` && detPath.isHostedLive, "detectIncomingLiveSpaceUrl /live/ failed");

  const detQuery = detectIncomingLiveSpaceUrl({
    pathname: "/",
    search: "?follow=https%3A%2F%2Fraw.githubusercontent.com%2Fa%2Fb%2Fmain%2Fs.leaf",
    origin: "https://example.test",
  });
  assert(detQuery?.feedUrl === "https://raw.githubusercontent.com/a/b/main/s.leaf", "detectIncomingLiveSpaceUrl ?follow= failed");

  const liveLeafBody = 'title "Romans — Spring 2027"\nv11n eng\nby human:"Pastor Mark"\n\n@ROM.8.28\n  mark gold #romans\n  note: #romans\n    God works all things for good.\n';
  const fetched200 = await fetchLiveSpaceFeed(
    `https://example.test/live/${tok}`,
    null,
    (async () =>
      new Response(liveLeafBody, {
        status: 200,
        headers: { "content-type": "text/plain; charset=utf-8", etag: '"lf-abc123"' },
      })) as unknown as typeof fetch,
  );
  assert(
    fetched200.ok &&
      fetched200.status === "updated" &&
      fetched200.title === "Romans — Spring 2027" &&
      fetched200.author === "Pastor Mark" &&
      fetched200.artifactCount === 2 &&
      fetched200.firstChapter === "ROM.8" &&
      fetched200.etag === '"lf-abc123"',
    `fetchLiveSpaceFeed 200 mismatch: ${JSON.stringify(fetched200)}`,
  );

  const fetched304 = await fetchLiveSpaceFeed(
    `https://example.test/live/${tok}`,
    '"lf-abc123"',
    (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const hdrs = init?.headers as Record<string, string> | undefined;
      assert(hdrs?.["If-None-Match"] === '"lf-abc123"', "If-None-Match header missing");
      return new Response(null, { status: 304, headers: { etag: '"lf-abc123"' } });
    }) as unknown as typeof fetch,
  );
  assert(fetched304.ok && fetched304.status === "not_modified", "fetchLiveSpaceFeed 304 failed");

  const fetchedHtml = await fetchLiveSpaceFeed(
    "https://example.test/not-a-leaf",
    null,
    (async () => new Response("<!doctype html><html><body>Hello</body></html>", { status: 200 })) as unknown as typeof fetch,
  );
  assert(!fetchedHtml.ok, "HTML payload must be rejected by fetchLiveSpaceFeed");

  const fetchedRevoked = await fetchLiveSpaceFeed(
    `https://example.test/live/${tok}`,
    null,
    (async () => new Response("Not found", { status: 404 })) as unknown as typeof fetch,
  );
  assert(!fetchedRevoked.ok && fetchedRevoked.error.includes("revoked"), "404 live feed must surface revoked/not found error");

  const identity = deriveLiveLayerIdentity("Romans — Spring 2027", `https://example.test/live/${tok}.leaf`);
  const groups = groupLoadedSpaces(
    [
      {
        id: identity.id,
        name: identity.filename,
        source: liveLeafBody,
        enabled: true,
        feedUrl: `https://example.test/live/${tok}.leaf`,
        feedEtag: '"lf-abc123"',
        feedSyncedAt: 1700000000,
      },
    ],
    null,
  );
  assert(
    groups.length === 1 &&
      groups[0].id === "following" &&
      groups[0].works[0].title === "Romans — Spring 2027" &&
      groups[0].works[0].entries[0].feedUrl === `https://example.test/live/${tok}.leaf`,
    `groupLoadedSpaces following classification mismatch: ${JSON.stringify(groups)}`,
  );
}

console.log(`ALL SHARE LINK CHECKS PASSED (${assertions} assertions).`);
