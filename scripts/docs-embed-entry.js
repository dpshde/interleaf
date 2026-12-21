import { loadInterleaf } from "../packages/interleaf/index.js";
import {
  createBibleSdkSource,
  defineInterleafPassage,
} from "../packages/interleaf-embed/core.js";
import bsbChapterSeed from "./.docs-bsb-seed.json";
import {
  formatQueryBadge,
  lookupSeededBsbPassage,
  QUERY_SAMPLE_LEAF,
  summarizeQueryResultItem,
} from "./docs-bsb.mjs";

export const PASSAGE_PRESETS = {
  marks: `by human:dylan

@ROM.8.1-3
  read 2026-12-19
  mark blue "no condemnation" #justification [tr BSB]
  mark gold "law of the Spirit of life" #spirit [tr BSB]
  xref -> ROM.5.1 [rel parallel, by source:tsk]
  xref -> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]
  note: #justification
    Forensic acquittal answers [[ROM.5.16]].
`,
  provenance: `by human:dylan

@ROM.8.3-4
  mark gold "condemned sin in the flesh" #incarnation [tr BSB]
  xref -> LEV.4.3 [rel alludes, by ai:claude-sonnet-4]
  note: [by ai:claude-sonnet-4, verified human:dylan 2026-12-19]
    "For sin" (peri hamartias) echoes the LXX sin offering.
  note: #sermon [via tool:capture, date 2026-12-20]
    Handwritten margin note awaiting one-click verification.
`,
  chain: `by human:dylan

@ISA.52.13-53.5
  mark purple "pierced for our transgressions" #atonement [tr BSB]
  xref -> ROM.8.32, 1PE.2.24 [rel fulfills]
  note: #servant
    Spans the chapter break from 52:13 into 53:5 seamlessly.

chain "Suffering Servant" [rel fulfills]
  ISA.53.5 -> MRK.10.45 -> ROM.8.3
`,
};

let enginePromise = null;

function createSeededDocsSource(engine) {
  const fallback = createBibleSdkSource(engine);
  return {
    id: fallback.id,
    defaultVersionId: "BSB",
    bibleProvider: fallback.bibleProvider,
    peek(canonRef, versionId) {
      const seeded = lookupSeededBsbPassage(engine, bsbChapterSeed, canonRef, versionId);
      if (seeded) return seeded;
      return fallback.peek(canonRef, versionId);
    },
    async getPassage(canonRef, versionId) {
      const seeded = lookupSeededBsbPassage(engine, bsbChapterSeed, canonRef, versionId);
      if (seeded) return seeded;
      return fallback.getPassage(canonRef, versionId);
    },
  };
}

function bindPassagePresets(container) {
  if (container.dataset.presetsBound === "1") return;
  container.dataset.presetsBound = "1";

  const passage = container.querySelector("interleaf-passage");
  const presetBtns = container.querySelectorAll("[data-wb-preset]");
  if (!passage || !presetBtns.length) return;

  presetBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-wb-preset");
      const leaf = key ? PASSAGE_PRESETS[key] : null;
      if (!leaf) return;
      presetBtns.forEach((b) => b.setAttribute("aria-pressed", b === btn ? "true" : "false"));
      passage.leafSource = leaf;
    });
  });
}

function bindQueryPlayground(box, engine) {
  if (box.dataset.queryBound === "1") return;
  box.dataset.queryBound = "1";

  const queryInput = box.querySelector("[data-ql-input]");
  const countEl = box.querySelector("[data-ql-count]");
  const resultsEl = box.querySelector("[data-ql-results]");
  const queryChips = box.querySelectorAll("[data-ql-chip]");
  if (!queryInput || !countEl || !resultsEl) return;

  const syncChipStates = (q) => {
    const trimmed = q.trim();
    queryChips.forEach((chip) => {
      const match = chip.getAttribute("data-ql-chip") === trimmed;
      chip.setAttribute("aria-pressed", match ? "true" : "false");
    });
  };

  const runLiveQuery = () => {
    const q = queryInput.value.trim();
    syncChipStates(q);
    resultsEl.textContent = "";

    if (!q) {
      countEl.textContent = "0 matches";
      return;
    }

    let res;
    try {
      res = engine.query(QUERY_SAMPLE_LEAF, q);
    } catch (err) {
      countEl.textContent = "invalid query";
      const li = document.createElement("li");
      li.className = "live-query-err";
      li.textContent = err instanceof Error ? err.message : String(err);
      resultsEl.appendChild(li);
      return;
    }

    if (!res || res.ok === false || res.error) {
      countEl.textContent = "invalid query";
      const li = document.createElement("li");
      li.className = "live-query-err";
      li.textContent = (res && res.error) || "Invalid query expression.";
      resultsEl.appendChild(li);
      return;
    }

    const items = Array.isArray(res.items) ? res.items : [];
    const total = typeof res.total === "number" ? res.total : items.length;
    countEl.textContent = `${total} ${total === 1 ? "match" : "matches"}`;

    if (items.length === 0) {
      const li = document.createElement("li");
      li.className = "live-query-empty";
      li.textContent = "No matching items in sample study.leaf.";
      resultsEl.appendChild(li);
      return;
    }

    for (const item of items.slice(0, 6)) {
      const li = document.createElement("li");
      li.className = "live-query-row";

      const kind = document.createElement("span");
      kind.className = "live-query-kind";
      kind.textContent = item.kind || "item";

      const ref = document.createElement("span");
      ref.className = "live-query-ref";
      ref.textContent = item.ref || "";

      const summary = document.createElement("span");
      summary.className = "live-query-summary";
      summary.textContent = summarizeQueryResultItem(item);

      li.append(kind, ref, summary);

      if (item.blame) {
        const b = formatQueryBadge(item.blame);
        if (b.text) {
          const prov = document.createElement("span");
          prov.className = `live-query-prov${b.cls ? ` ${b.cls}` : ""}`;
          prov.textContent = b.text;
          li.appendChild(prov);
        }
      }

      resultsEl.appendChild(li);
    }
  };

  queryChips.forEach((chip) => {
    chip.addEventListener("click", () => {
      queryInput.value = chip.getAttribute("data-ql-chip") || "";
      runLiveQuery();
    });
  });

  queryInput.addEventListener("input", runLiveQuery);
}

export function hydrateDocsEmbeds() {
  if (!enginePromise) {
    enginePromise = loadInterleaf("/interleaf_wasm.wasm").then((engine) => {
      const source = createSeededDocsSource(engine);
      defineInterleafPassage({ engine, source });
      return engine;
    });
  }
  return enginePromise.then((engine) => {
    document.querySelectorAll("[data-live-presets]").forEach((el) => bindPassagePresets(el));
    document.querySelectorAll("[data-live-query]").forEach((el) => bindQueryPlayground(el, engine));
  });
}
