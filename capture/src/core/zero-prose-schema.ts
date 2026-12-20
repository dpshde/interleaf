import type { InterleafEngine } from "../../../packages/interleaf/index.js";
import type { CapturePrecision, VerbatimSpan } from "./types.js";

/**
 * Build the strict span-first zero-prose JSON Schema enforced on Cloudflare Workers AI.
 *
 * Structural invariant ("make impossible states impossible"):
 *   - Every span `0..N-1` has a required key `s0..s{N-1}`.
 *   - ZERO free-text prose string fields exist anywhere in the schema.
 *   - `ref` allows `""` (empty) when `kind === "filter"`, so the model is never forced
 *     to invent a verse reference for dates, prayer lists, errands, or broad thoughts.
 */
export function buildZeroProseRoutingSchema(
  spans: readonly VerbatimSpan[],
  engine: InterleafEngine,
): Record<string, unknown> {
  const bookCodes = engine
    .booksCatalog()
    .map((b) => b.code)
    .join("|");
  // Allows empty string (when filtered), book (1SA), chapter (1SA.14), chapter range (1SA.13-14),
  // verse (1SA.14.6), verse range (1SA.14.24-27), or cross-chapter pericope (ISA.52.13-53.12).
  const usfmOrEmpty = `^(|(${bookCodes})(\\.[1-9][0-9]{0,2}(-[1-9][0-9]{0,2}|\\.[1-9][0-9]{0,2}(-([1-9][0-9]{0,2}\\.)?[1-9][0-9]{0,2})?)?)?)$`;

  const properties: Record<string, unknown> = {};
  const required: string[] = [];

  for (const sp of spans) {
    const key = `s${sp.id}`;
    required.push(key);
    properties[key] = {
      type: "object",
      additionalProperties: false,
      required: ["kind", "ref", "to_ref", "rel", "confidence", "filter_reason"],
      properties: {
        kind: { type: "string", enum: ["note", "xref", "header", "filter"] },
        ref: { type: "string", pattern: usfmOrEmpty },
        to_ref: { type: "string", pattern: usfmOrEmpty },
        rel: {
          type: "string",
          enum: ["see", "quotes", "alludes", "fulfills", "parallel", "contrasts"],
        },
        confidence: { type: "string", enum: ["high", "medium", "low"] },
        filter_reason: {
          type: "string",
          enum: [
            "none",
            "metadata_date_title",
            "non_scripture_clutter",
            "too_broad_no_unique_ref",
            "ambiguous_no_clear_ref",
            "illegible_noise",
          ],
        },
      },
    };
  }

  return {
    type: "object",
    additionalProperties: false,
    required,
    properties,
  };
}

export function buildZeroProseRoutingPrompt(
  spans: readonly VerbatimSpan[],
  options: {
    chapterHint?: string | null;
    precision?: CapturePrecision;
    sourceLabel?: string;
    passageContext?: string;
  } = {},
): string {
  const lines = spans.map((sp) => {
    const refTag = sp.detectedRefs.length > 0 ? ` [refs=${sp.detectedRefs.join(",")}]` : "";
    const pageTag = sp.page !== undefined ? ` (p.${sp.page})` : "";
    const paraTag = sp.paragraph !== undefined ? ` [p${sp.paragraph}]` : "";
    return `  ${sp.id}${pageTag}${paraTag}: ${JSON.stringify(sp.rawText)}${refTag}`;
  });

  const hintBlock = options.chapterHint?.trim()
    ? `Active chapter/passage hint: ${options.chapterHint.trim()}\n`
    : "No active chapter hint provided.\n";

  const precision = options.precision ?? "verse";
  const modality = options.sourceLabel ?? spans[0]?.sourceKind ?? "text";
  const hasPassageContext = Boolean(options.passageContext?.trim());

  return [
    `You are a strict Scripture-reference classifier, cross-reference router, and non-Scripture filter for Interleaf (.leaf) study captures (source: ${modality}).`,
    "You NEVER write, edit, or summarize note prose. Output ONLY compact JSON tuples with canonical USFM codes and enums.",
    "",
    hintBlock,
    `Preferred precision: ${precision} (pin each thought to the tightest accurate verse or short verse range like ROM.8.1, 1SA.14.6, 1CO.10.23, or LUK.15.25-32; use chapter/range like 1SA.13-14 or 1CO.10 ONLY for whole-passage synthesis).`,
    "",
    'OUTPUT FORMAT (strict compact JSON): {"s":[...]} with one tuple per span id:',
    '- Heading / opening reading-context line: [id, "h", "USFM_REF"]  (e.g. [0,"h","1SA.13-14"])',
    '- Study note (no xref): [id, "n", "USFM_REF"]  (e.g. [2,"n","1CO.10.23"])',
    '- Standalone xref OR comparative note citing another passage: [id, "x"|"n", "ACTIVE_REF", "TO_REF", "see|quotes|alludes|fulfills|parallel|contrasts"]',
    '- Filtered non-Scripture item: [id, "f", "m|c|b|a|i"]  (m=date/title/notebook header, c=errands/prayer-list/clutter, b=too_broad_no_unique_ref, a=ambiguous, i=illegible)',
    "",
    "RULES:",
    '1. HEADINGS (`"h"`): Standalone passage headings or reading-context openers (e.g. "Romans 8:1-2", "1 Corinthians 10", "I just finished 1 Samuel 13 and 14.").',
    hasPassageContext
      ? '2. STUDY NOTES (`"n"`): Every study reflection, sermon point, outline bullet, question, or quote discussing the active passage MUST get `"n"` anchored to the tightest accurate verse or verse range in the Passage Text below (or the active chapter like `1CO.10` / `1SA.13-14` for whole-passage points). NEVER filter genuine sermon/study points that belong to an active passage! Keep dependent follow-up sentences/bullets (e.g. "- This is a good question", "- Tends to project onto others", "Seems like...") on the SAME ref as the point they continue.'
      : '2. STUDY NOTES (`"n"`): Notes discussing the active passage OR verbally unreferenced notes that unmistakably quote/discuss ONE specific biblical verse, scene, or parable get `"n"` with the tightest accurate USFM ref. Keep dependent follow-up lines on the same ref.',
    '3. CROSS-REFERENCES (`"x"` or 5-tuple `"n"`):',
    '   - Standalone cross-reference callouts (`cf. 2 Chron 14:11`, `ct. Judges 7:2`, `-> John 3:18`, `cf. Rom 5:1, Gal 2:16`) MUST emit `[id, "x", ACTIVE_REF, TO_REF, rel]` (NEVER empty ACTIVE_REF! Use `contrasts` for `ct.`, `quotes`/`alludes`/`fulfills`/`parallel` when explicit, else `see`).',
    '   - Reflection notes that compare or allude to ANOTHER passage — explicitly ("Paul echoes Romans 5:1") OR implicitly ("This reminds me of David telling Goliath the battle belongs to the Lord" -> `1SA.17.47`) — MUST emit `[id, "n", ACTIVE_REF, TO_REF, rel]`. Never use `"x"` for a note quoting the active passage itself.',
    '4. STRICT FILTERING (`[id, "f", code]`): Exclude ONLY items that do not belong in `.leaf` Scripture notes:',
    '   - `"m"`: dates, timestamps, page numbers, notebook/service titles (e.g. "Oct 19, 2026", "HV Sermon Notes Bible").',
    '   - `"c"`: prayer lists for individuals, groceries, errands, church logistics, todos.',
    '   - `"b"`: broad generic devotional truisms ("God is faithful when life feels heavy") when NOT under an active passage heading, OR casual non-study throwaway remarks ("Saul is honestly a bit perplexing to me lol").',
    '   - `"i"`: garbled/unreadable OCR noise.',
    "5. Use canonical 3-letter USFM book codes (GEN, EXO, 1SA, PSA, ISA, MAT, LUK, JHN, ROM, 1CO, GAL, EPH, PHP, HEB, REV, etc.).",
    ...(hasPassageContext
      ? ["", "Passage Text (BSB) for exact verse grounding:", options.passageContext!.trim()]
      : []),
    "",
    `Spans (emit one compact tuple for every id 0..${spans.length - 1}):`,
    ...lines,
    "",
    "Return ONLY the compact JSON object.",
  ].join("\n");
}

export function buildBiblicalWhisperPrompt(chapterHint?: string | null): string {
  const base =
    "Bible reading reflection notes. Canonical books like Genesis, Exodus, Psalms, Proverbs, Isaiah, Jeremiah, Ezekiel, Habakkuk, Matthew, Luke, John, Romans, Corinthians, Galatians, Ephesians, Philippians, Colossians, Thessalonians, Philemon, Hebrews, Revelation, Interleaf.";
  const hint = chapterHint?.trim();
  return hint ? `${base} Reading passage: ${hint}.` : base;
}
