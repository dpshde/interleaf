import { formatActorDisplay } from "../core/actor-display";
import { humanRefLabel, parseRef } from "../core/bible";
import { tokenizeScript } from "../core/highlight";
import { importToLeaf } from "../core/importers";
import { DEFAULT_LIBRARY_ORIGIN, mergeBuiltInLenses, type LibraryCatalog } from "../core/leaf-library";
import { parseDocument, type Artifact } from "../core/parser";
import { evaluateQuery } from "../core/query";
import { engMaxVerse, findPhraseSpan, initInterleafWasm } from "../core/wasm-bridge";
import { renderInterleafPassageDeclarativeShadowHtml } from "../../scripts/docs-bsb.mjs";
import {
  buildAnatomyListHtml,
  buildDecadeRailHtml,
  buildGuestAccountBarHtml,
  buildImportTabsHtml,
  buildLibraryFootHtml,
  buildLibraryListHtml,
  buildLibraryTabsHtml,
  buildQueryTabsHtml,
  buildTimelineDetailHtml,
  buildTimelineStepsHtml,
  buildVerseStageHtml,
  escapeHtml,
  renderArrowUpIconSvg,
  renderChevronSvg,
  renderHighlightedEmbedHtmlSnippet,
  renderHighlightedLine,
  renderHighlightedQueryHtml,
  renderHighlightedTokens,
  renderLandingShellHtml,
  renderResetIconSvg,
  renderResultSummaryHtml,
} from "./landing-markup";
import {
  DECADE_FOLDS,
  EMBED_BSB_SEED,
  EMBED_SAMPLE_LEAF,
  ILLUSTRATIVE_LEAF_SOURCE,
  IMPORT_SAMPLES,
  QUERY_PRESETS,
  SYNTAX_ANATOMY,
  VERSE_SNIPPETS,
} from "./sample-data";

/**
 * Minimal offline-safe fallback seed used ONLY if build-time fetch of
 * `https://interleaf.bible/library/catalog.json` cannot reach the network.
 * Live production & normal builds always pre-render the full live R2 catalog.
 */
const OFFLINE_LIBRARY_FALLBACK: LibraryCatalog = {
  version: 1,
  bucket: "interleaf-library",
  updatedAt: "2026-12-21T00:00:00.000Z",
  totals: {
    packs: 6,
    files: 6,
    notes: 65067,
    xrefs: 342756,
    chains: 442,
    rawBytes: 85100000,
    brBytes: 18500000,
    gzBytes: 27000000,
  },
  packs: [
    {
      id: "tsk",
      category: "xrefs",
      title: "Treasury of Scripture Knowledge (OpenBible.info)",
      shortTitle: "Treasury of Scripture Knowledge",
      author: "OpenBible.info (CC-BY 4.0)",
      by: "source:tsk",
      description: "341,488 positive-voted cross-references across all 66 books derived from TSK.",
      license: "CC BY 4.0",
      licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
      upstreamUrl: "https://a.openbible.info/data/cross-references.zip",
      kind: "single",
      notes: 0,
      xrefs: 341488,
      chains: 0,
      rawBytes: 4330000,
      brBytes: 890000,
      gzBytes: 1200000,
      path: "tsk/openbible.leaf",
    },
    {
      id: "matthew-henry",
      category: "commentaries",
      title: "Matthew Henry's Complete Commentary",
      shortTitle: "Matthew Henry's Commentary",
      author: "Matthew Henry",
      by: "source:matthew-henry",
      description: "Complete devotional and expository commentary across all 66 books from native CCEL ThML XML.",
      license: "Public Domain",
      licenseUrl: "https://creativecommons.org/publicdomain/mark/1.0/",
      upstreamUrl: "https://ccel.org/ccel/henry/mhc1",
      kind: "single",
      notes: 4257,
      xrefs: 0,
      chains: 0,
      rawBytes: 34700000,
      brBytes: 7980000,
      gzBytes: 11200000,
      path: "ccel/matthew-henry.leaf",
    },
    {
      id: "john-calvin",
      category: "commentaries",
      title: "John Calvin's Commentaries",
      shortTitle: "Calvin's Commentaries",
      author: "John Calvin",
      by: "source:john-calvin",
      description: "Verse-anchored Reformation exegesis with Unicode Hebrew & Greek across 48 books.",
      license: "Public Domain",
      licenseUrl: "https://creativecommons.org/publicdomain/mark/1.0/",
      upstreamUrl: "https://ccel.org/ccel/calvin/commentaries",
      kind: "single",
      notes: 13460,
      xrefs: 0,
      chains: 0,
      rawBytes: 35900000,
      brBytes: 8010000,
      gzBytes: 11500000,
      path: "helloao/john-calvin.leaf",
    },
    {
      id: "treasury-of-david",
      category: "commentaries",
      title: "Charles Spurgeon: The Treasury of David",
      shortTitle: "Spurgeon: Treasury of David",
      author: "Charles H. Spurgeon",
      by: "source:charles-spurgeon",
      description: "Classic 7-volume devotional and expository commentary on all 150 Psalms.",
      license: "Public Domain",
      licenseUrl: "https://creativecommons.org/publicdomain/mark/1.0/",
      upstreamUrl: "https://github.com/dpshde/interleaf-library",
      kind: "single",
      notes: 33430,
      xrefs: 0,
      chains: 0,
      rawBytes: 3100000,
      brBytes: 680000,
      gzBytes: 980000,
      path: "andcross/treasury-of-david.leaf",
    },
    {
      id: "catena",
      category: "church-fathers",
      title: "Catena Aurea (Thomas Aquinas)",
      shortTitle: "Aquinas: Catena Aurea",
      author: "Thomas Aquinas (comp.)",
      by: "source:catena",
      description: "Gospel commentary woven from Augustine, Chrysostom, Jerome, Ambrose & more.",
      license: "Public Domain",
      licenseUrl: "https://creativecommons.org/publicdomain/mark/1.0/",
      upstreamUrl: "https://ccel.org/ccel/aquinas/catena1.xml",
      kind: "single",
      notes: 12070,
      xrefs: 0,
      chains: 0,
      rawBytes: 6130000,
      brBytes: 1380000,
      gzBytes: 1900000,
      path: "helloao/catena.leaf",
    },
    {
      id: "westminster_confession_of_faith",
      category: "creeds",
      title: "Westminster Confession of Faith (1647)",
      shortTitle: "Westminster Confession",
      author: "Westminster Assembly (1647)",
      by: "source:westminster-confession-of-faith",
      description: "Confession proof-texts anchored to Scripture with 442 doctrinal chains.",
      license: "Public Domain",
      licenseUrl: "https://archive.org/details/humbleadviceofas00west/mode/2up",
      upstreamUrl: "https://raw.githubusercontent.com/NonlinearFruit/Creeds.json/master/creeds/westminster_confession_of_faith.json",
      kind: "single",
      notes: 1850,
      xrefs: 1268,
      chains: 442,
      rawBytes: 1040000,
      brBytes: 170000,
      gzBytes: 240000,
      path: "creeds/westminster_confession_of_faith.leaf",
    },
  ],
};

async function loadBuildTimeLibraryCatalog(): Promise<LibraryCatalog> {
  try {
    const res = await fetch(`${DEFAULT_LIBRARY_ORIGIN}/library/catalog.json`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) {
      const data = (await res.json()) as LibraryCatalog;
      if (data && Array.isArray(data.packs) && data.packs.length > 0) {
        return mergeBuiltInLenses(data);
      }
    }
  } catch {
    // Offline build fallback
  }
  return mergeBuiltInLenses(OFFLINE_LIBRARY_FALLBACK);
}

/**
 * Renders the complete initial guest landing page HTML at build time using the
 * single-source-of-truth Rust WASM engine (`interleaf-core`).
 *
 * Output matches `mountLandingPage()` 1:1 so client hydration attaches listeners
 * in place with zero DOM replacement and zero layout shift.
 */
export async function renderLandingSsrHtml(): Promise<string> {
  await initInterleafWasm();

  const activeSource = ILLUSTRATIVE_LEAF_SOURCE;
  const activeFoldIndex = 3; // 04 · 2026
  const qbTarget = "notes";
  const qbScope = "ROM";
  const activeQuery = "notes where ref in ROM";
  const activeRef = "ROM.8.1-2";
  const activeSourceLine = 6;

  const doc = parseDocument(activeSource);
  const result = evaluateQuery(activeQuery, doc, [], "BSB");

  // 1. Decade rail + timeline steps + detail
  const decadeRailHtml = buildDecadeRailHtml(activeFoldIndex, "true");
  const timelineStepsHtml = buildTimelineStepsHtml(activeFoldIndex);
  const currentFold = DECADE_FOLDS[activeFoldIndex] ?? DECADE_FOLDS[3];
  const demoLines = activeSource.split("\n");
  const matchedLine = demoLines.find((l) => l.includes(currentFold.highlightLineMatch));
  const timelineDetailHtml = buildTimelineDetailHtml(
    currentFold,
    matchedLine ? renderHighlightedLine(matchedLine.trim()) : "",
  );

  // 2. Query builder <select> options (exact match to renderQueryBlocks)
  const targets: readonly [string, string][] = [
    ["notes", "Notes"],
    ["marks", "Highlights"],
    ["artifacts", "All study"],
    ["chains", "Chains"],
    ["reads", "Reading log"],
  ];
  const qbTargetOptionsHtml = targets
    .map(([val, lbl]) => `<option value="${val}"${val === qbTarget ? " selected" : ""}>${lbl}</option>`)
    .join("");

  const scopes = new Map<string, string>([
    ["", "Anywhere"],
    ["ROM", "Romans"],
    ["ROM.8", "Romans 8"],
    ["ROM.5", "Romans 5"],
  ]);
  for (const art of doc.artifacts) {
    const refStr = "ref" in art ? art.ref : art.from;
    const book = refStr.split(".")[0];
    if (book && !scopes.has(book)) scopes.set(book, humanRefLabel(book));
  }
  const qbScopeOptionsHtml = Array.from(scopes.entries())
    .map(([val, lbl]) => `<option value="${escapeHtml(val)}"${val === qbScope ? " selected" : ""}>${escapeHtml(lbl)}</option>`)
    .join("");

  const authors = new Map<string, string>([
    ["", "Anyone"],
    ["human:dylan", "Dylan"],
    ["human:clara", "Clara"],
    ["ai-unverified", "Unverified AI"],
  ]);
  for (const art of doc.artifacts) {
    if (art.blame.actorKind === "human" && !authors.has(art.blame.by)) {
      authors.set(art.blame.by, formatActorDisplay(art.blame.by));
    }
  }
  const qbAuthorOptionsHtml = Array.from(authors.entries())
    .map(([val, lbl]) => `<option value="${escapeHtml(val)}"${val === "" ? " selected" : ""}>${escapeHtml(lbl)}</option>`)
    .join("");

  const tags = new Set<string>(["#justification", "#adoption", "#family", "#assurance"]);
  for (const art of doc.artifacts) {
    if ("tags" in art) {
      for (const t of art.tags) tags.add(t);
    }
  }
  const qbTagOptionsHtml = [
    `<option value="" selected>Any tag</option>`,
    ...Array.from(tags).map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`),
  ].join("");

  // 3. Verse stage
  const verseSnippet = VERSE_SNIPPETS[activeRef] ?? VERSE_SNIPPETS["ROM.8.1-2"];
  const verseStageHtml = buildVerseStageHtml(verseSnippet, true);

  // 4. Query results list
  const queryCountText = result.ok
    ? `${result.items.length} ${result.items.length === 1 ? "match" : "matches"}`
    : "editing…";

  const resultsListHtml = result.ok
    ? result.items
        .slice(0, 12)
        .map((item) => {
          const itemKey = `${item.kind}:${item.sourceLine ?? item.id}`;
          const dateLabel = item.date ?? item.blame?.date ?? "";
          const isAi = item.blame?.actorKind === "ai";
          const isVerified = item.blame?.status === "verified" && isAi;
          const aiLabel = formatActorDisplay(item.blame?.by, { compactAi: true }) || "ai";
          const provHtml = isAi
            ? isVerified
              ? `<span class="il-ai-pill is-verified">${escapeHtml(aiLabel)} ✓</span>`
              : `<span class="il-ai-pill">${escapeHtml(aiLabel)} · proposed</span><button type="button" class="il-inline-verify" data-action="verify-ai" data-verify-line="${item.sourceLine ?? ""}">Verify</button>`
            : escapeHtml(formatActorDisplay(item.blame?.by ?? "human:dylan"));
          const isSelected = item.sourceLine === activeSourceLine;
          return `
            <div class="il-result-item" role="listitem" data-expanded="false">
              <div
                class="il-result-row"
                role="button"
                tabindex="0"
                aria-expanded="false"
                data-res-key="${escapeHtml(itemKey)}"
                data-res-ref="${escapeHtml(item.ref)}"
                data-res-line="${item.sourceLine ?? ""}"
                data-selected="${isSelected ? "true" : "false"}"
              >
                <span class="il-res-date">${escapeHtml(dateLabel)}</span>
                <span class="il-res-ref">${escapeHtml(humanRefLabel(item.ref))}</span>
                <span class="il-res-summary">${renderResultSummaryHtml(item)}</span>
                <span class="il-res-prov" data-ai="${isAi && !isVerified ? "true" : "false"}" data-verified="${isVerified ? "true" : "false"}">
                  ${provHtml}
                </span>
                ${renderChevronSvg()}
              </div>
            </div>
          `;
        })
        .join("")
    : "";

  // 5. Tokenized .leaf script lines
  const hotLines = new Set<number>([activeSourceLine]);
  if (result.ok) {
    for (const item of result.items.slice(0, 6)) {
      if (item.sourceLine) hotLines.add(item.sourceLine);
    }
  }
  const tokenizedLines = tokenizeScript(activeSource);
  const scriptCodeHtml = tokenizedLines
    .map((tokens, i) => {
      const lineNum = i + 1;
      const hot = hotLines.has(lineNum);
      return `
            <div class="il-code-line" data-line="${lineNum}" data-hot="${hot ? "true" : "false"}" data-focus="false">
              <span class="il-ln">${String(lineNum).padStart(2, "0")}</span>
              <span class="il-code-text">${renderHighlightedTokens(tokens)}</span>
            </div>
          `;
    })
    .join("");

  // 6. Syntax anatomy section (#syntax)
  const activeAnatomy = SYNTAX_ANATOMY[0];
  const anatomyListHtml = buildAnatomyListHtml(activeAnatomy.id);
  const anatomyInputHtml = activeAnatomy.sampleLine.includes("\n")
    ? `<textarea class="il-anatomy-input" aria-label="Editable .leaf syntax example" spellcheck="false" rows="3" data-anatomy-input>${escapeHtml(activeAnatomy.sampleLine)}</textarea>`
    : `<input type="text" class="il-anatomy-input il-anatomy-input--single" aria-label="Editable .leaf syntax line" spellcheck="false" value="${escapeHtml(activeAnatomy.sampleLine)}" data-anatomy-input />`;
  let anatomyAfterHtml = `<div class="il-after-meta">Valid .leaf line</div>`;
  const trimmedAnat = activeAnatomy.sampleLine.trim();
  if (trimmedAnat.startsWith("@")) {
    const ref = parseRef(trimmedAnat.slice(1));
    if (ref) {
      const snip = VERSE_SNIPPETS[ref.canonical];
      anatomyAfterHtml = `
            <div class="il-after-head">
              <span class="il-after-ref">${escapeHtml(humanRefLabel(ref.canonical))} <span class="il-verse-tr">${escapeHtml(ref.canonical)}</span></span>
              <span class="il-after-kind">canonical anchor</span>
            </div>
            ${snip ? `<p class="il-after-verse">${escapeHtml(snip.text)}</p>` : `<p class="il-after-meta">Validated offline across 1,189 chapters (v11n eng).</p>`}
          `;
    }
  }
  const anatomyDetailHtml = `
        <div class="il-anatomy-stage">
          <div class="il-anatomy-stage-head">
            <span>.leaf source</span>
            <button type="button" class="il-link-btn il-ico-btn" data-action="reset-anatomy-draft" aria-label="Reset example" title="Reset example">${renderResetIconSvg()}</button>
          </div>
          <div class="il-anatomy-stage-body" data-anatomy-input-wrap>${anatomyInputHtml}</div>
        </div>
        <div class="il-anatomy-stage il-anatomy-stage--after">
          <div class="il-anatomy-stage-head">
            <span>Rendered view</span>
            <span class="il-anatomy-live-tag" data-anatomy-live-tag data-state="live">Live WASM</span>
          </div>
          <div class="il-anatomy-stage-body il-anatomy-after" data-anatomy-after data-ok="true">${anatomyAfterHtml}</div>
        </div>
      `;

  // 7. Query recipes section (#queries)
  const activePreset = QUERY_PRESETS[0];
  const presetRes = evaluateQuery(activePreset.query, doc, [], "BSB");
  const presetHitsHtml = presetRes.ok
    ? presetRes.items
        .slice(0, 4)
        .map((item) => {
          const isAi = item.blame?.actorKind === "ai";
          const isVerified = isAi && item.blame?.status === "verified";
          const aiLabel = formatActorDisplay(item.blame?.by, { compactAi: true }) || "ai";
          const provInner = isAi
            ? isVerified
              ? `<span class="il-ai-pill is-verified">${escapeHtml(aiLabel)} ✓</span>`
              : `<span class="il-ai-pill">${escapeHtml(aiLabel)} · proposed</span>`
            : escapeHtml(formatActorDisplay(item.blame?.by));
          return `
                <div class="il-recipe-hit">
                  <span class="il-res-ref">${escapeHtml(humanRefLabel(item.ref))}</span>
                  <span class="il-recipe-hit-text">${renderResultSummaryHtml(item)}</span>
                  <span class="il-recipe-hit-by" data-ai="${isAi && !isVerified ? "true" : "false"}" data-verified="${isVerified ? "true" : "false"}">${provInner}</span>
                </div>
              `;
        })
        .join("")
    : "";
  const queryRecipesHtml = `
        <div class="il-panel-head il-panel-head--between">
          <span>Live query recipes</span>
          <span class="il-recipe-meta" data-qpanel-meta>${
            presetRes.ok ? `${presetRes.items.length} ${presetRes.items.length === 1 ? "match" : "matches"} · local WASM` : ""
          }</span>
        </div>
        <div class="il-qtab-strip" role="group" aria-label="Live query presets">${buildQueryTabsHtml(activePreset.id)}</div>
        <div class="il-qexpr-bar">
          <code class="il-qexpr-code" data-qpanel-expr>${renderHighlightedQueryHtml(activePreset.query)}</code>
          <button type="button" class="il-script-btn" data-run-recipe="${escapeHtml(activePreset.query)}" data-qpanel-open title="Run in workbench">Try ${renderArrowUpIconSvg()}</button>
        </div>
        <div class="il-recipe-preview">
          <div class="il-recipe-caption" data-qpanel-caption>${escapeHtml(activePreset.description)}</div>
          <div class="il-recipe-hits" data-qpanel-hits>${presetHitsHtml}</div>
        </div>
      `;

  // 8. Portability converter section (#portability)
  const sample = IMPORT_SAMPLES[0];
  const importTabsHtml = buildImportTabsHtml(sample.id, sample.filename);
  const converted = importToLeaf(sample.content, {
    format: "auto",
    filename: sample.filename,
    by: "human:dylan",
  });
  const portOutputHtml = tokenizeScript(converted.source)
    .map((toks) => renderHighlightedTokens(toks))
    .join("\n");
  const marksLbl = `${converted.importedMarks} ${converted.importedMarks === 1 ? "highlight" : "highlights"}`;
  const notesLbl = `${converted.importedNotes} ${converted.importedNotes === 1 ? "note" : "notes"}`;
  const xrefsPart =
    converted.importedXrefs > 0
      ? ` · ${converted.importedXrefs} ${converted.importedXrefs === 1 ? "xref" : "xrefs"}`
      : "";
  const portStatsHtml = `
        <span>${escapeHtml(converted.format)} · ${marksLbl} · ${notesLbl}${xrefsPart}</span>
        <button type="button" class="il-btn-compose" data-action="signin-and-import">Sign in to import</button>
      `;

  // 8b. Embed widget section (#embed) — pre-rendered Declarative Shadow DOM on byte 1 (zero incremental render)
  const embedSnippetHtml = renderHighlightedEmbedHtmlSnippet(EMBED_SAMPLE_LEAF);
  const embedDeclarativeShadowHtml = renderInterleafPassageDeclarativeShadowHtml(
    {
      parse: parseDocument,
      parseRef,
      humanRefLabel,
      engMaxVerse,
      findPhraseSpan,
      tokenizeScript: (src) =>
        tokenizeScript(src) as ReadonlyArray<readonly { readonly kind: string; readonly text: string }[]>,
    },
    EMBED_BSB_SEED,
    EMBED_SAMPLE_LEAF,
    { editable: true, expand: null, version: "BSB" },
  );

  // 8b. Open .leaf Library shelf (pre-rendered from live R2 catalog with offline fallback)
  const ssrLibraryCatalog = await loadBuildTimeLibraryCatalog();
  const libraryTabsHtml = buildLibraryTabsHtml("all");
  const libraryListHtml = buildLibraryListHtml(ssrLibraryCatalog, "all");
  const libraryFootHtml = buildLibraryFootHtml(ssrLibraryCatalog);

  // 9. Provenance specimen (#provenance)
  const provLine = `xref <-> GAL.4.6 [rel quotes, by ai:gemini-4-neon, date 2026-02-18]`;
  const provLineHtml = provLine
    .split(/(by ai:[a-z0-9._-]+|verified human:[a-z0-9._-]+\s+\d{4}-\d{2}-\d{2})/i)
    .map((part) => {
      if (/^by ai:/i.test(part)) return `<mark class="il-prov-chip il-prov-chip--ai">${escapeHtml(part)}</mark>`;
      if (/^verified human:/i.test(part)) return `<mark class="il-prov-chip il-prov-chip--ok">${escapeHtml(part)}</mark>`;
      return renderHighlightedLine(part);
    })
    .join("");
  const provSpecimenHtml = `
      <div class="il-prov-state">
        <div class="il-prov-state-head">
          <span class="il-prov-label il-prov-label--ai">
            Proposed · AI Draft
          </span>
          <button type="button" class="il-mini-action" data-action="toggle-prov-demo" data-active="false" aria-label="Verify as dylan" title="Verify as dylan">
            <svg class="il-prov-check" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M2.25 6.25L4.75 8.75L9.75 3.25" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>Verify
          </button>
        </div>
        <code class="il-prov-code">${provLineHtml}</code>
      </div>
      <div class="il-prov-meta-line">
        <span>Original author: <code class="il-prov-author-ai">by ai:gemini-4-neon</code></span>
        <span class="il-prov-status" data-verified="false">Status: <strong>proposed</strong></span>
      </div>
    `;

  const innerHtml = renderLandingShellHtml({
    decadeRailHtml,
    scriptCodeHtml,
    qbTargetOptionsHtml,
    qbScopeOptionsHtml,
    qbAuthorOptionsHtml,
    qbTagOptionsHtml,
    qbTargetActive: "true",
    qbScopeActive: "true",
    qbAuthorActive: "false",
    qbTagActive: "false",
    qlInputValue: activeQuery,
    queryCountText,
    verseStageHtml,
    resultsListHtml,
    accountBarHtml: buildGuestAccountBarHtml(),
    timelineStepsHtml,
    timelineDetailHtml,
    anatomyListHtml,
    anatomyDetailHtml,
    queryRecipesHtml,
    importTabsHtml,
    importFilename: sample.filename,
    importInputText: sample.content,
    exportFilename: "converted-study.leaf",
    portOutputHtml,
    portStatsHtml,
    libraryTabsHtml,
    libraryListHtml,
    libraryFootHtml,
    embedSnippetHtml,
    embedDeclarativeShadowHtml,
    embedInitialLeaf: EMBED_SAMPLE_LEAF,
    provSpecimenHtml,
  });

  // Unused type import guard
  void (null as Artifact | null);

  return `<div class="il-landing" data-il-ssr="1">${innerHtml}</div>`;
}
