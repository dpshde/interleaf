import { loadInterleaf } from "../packages/interleaf/index.js";
import { defineInterleafPassage } from "../packages/interleaf-embed/core.js";

const WORKBENCH_PRESETS = {
  marks: {
    query: "notes where tag = #justification",
    leaf: `by human:dylan

@ROM.8.1-3
  read 2026-12-19
  mark blue "no condemnation" #justification [tr BSB]
  mark gold "law of the Spirit of life" #spirit [tr BSB]
  xref -> ROM.5.1 [rel parallel, by source:tsk]
  xref -> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]
  note: #justification
    Forensic acquittal answers [[ROM.5.16]].
`,
  },
  provenance: {
    query: "artifacts where trusted = false",
    leaf: `by human:dylan

@ROM.8.3-4
  mark gold "condemned sin in the flesh" #incarnation [tr BSB]
  xref -> LEV.4.3 [rel alludes, by ai:claude-sonnet-4]
  note: [by ai:claude-sonnet-4, verified human:dylan 2026-12-19]
    "For sin" (peri hamartias) echoes the LXX sin offering.
  note: #sermon [via tool:capture, date 2026-12-20]
    Handwritten margin note awaiting one-click verification.
`,
  },
  chain: {
    query: "xrefs where rel = fulfills",
    leaf: `by human:dylan

@ISA.52.13-53.5
  mark purple "pierced for our transgressions" #atonement [tr BSB]
  xref -> ROM.8.32, 1PE.2.24 [rel fulfills]
  note: #servant
    Spans the chapter break from 52:13 into 53:5 seamlessly.

chain "Suffering Servant" [rel fulfills]
  ISA.53.5 -> MRK.10.45 -> ROM.8.3
`,
  },
};

let enginePromise = null;

function formatActorBadge(blame) {
  const actor = String(blame.by || "");
  const via = blame.via || "";
  if (blame.status === "proposed") {
    const label = via && (via.startsWith("ai:") || via.startsWith("tool:")) ? `via ${via}` : actor;
    return { text: `${label} · proposed`, cls: "is-ai" };
  }
  if (blame.verifiedBy && (actor.startsWith("ai:") || actor.startsWith("tool:") || via)) {
    const origin = via ? `via ${via}` : actor;
    return { text: `${origin} · verified`, cls: "is-ok" };
  }
  if (actor.startsWith("human:")) return { text: actor.slice(6), cls: "" };
  if (actor.startsWith("source:")) return { text: actor.slice(7), cls: "" };
  if (actor.startsWith("group:")) return { text: actor.slice(6), cls: "" };
  return { text: actor, cls: "" };
}

function summarizeQueryItem(item) {
  if (item.kind === "xref" && item.toRef) {
    const rel = item.rel && item.rel !== "see" ? ` (${item.rel})` : "";
    return `-> ${item.toRef}${rel}`;
  }
  return item.snippet || item.title || item.toRef || item.ref || "";
}

function bindWorkbench(wb, engine) {
  if (wb.dataset.wbBound === "1") return;
  wb.dataset.wbBound = "1";

  const passage = wb.querySelector("interleaf-passage");
  const queryInput = wb.querySelector("[data-wb-query]");
  const countEl = wb.querySelector("[data-wb-count]");
  const resultsEl = wb.querySelector("[data-wb-results]");
  const presetBtns = wb.querySelectorAll("[data-wb-preset]");
  const queryChips = wb.querySelectorAll("[data-wb-qchip]");
  if (!passage || !queryInput || !countEl || !resultsEl) return;

  const syncChipStates = (q) => {
    const trimmed = q.trim();
    queryChips.forEach((chip) => {
      const match = chip.getAttribute("data-wb-qchip") === trimmed;
      chip.setAttribute("aria-pressed", match ? "true" : "false");
    });
  };

  const runLiveQuery = () => {
    const src = passage.leafSource || "";
    const q = queryInput.value.trim();
    syncChipStates(q);
    resultsEl.textContent = "";

    if (!q) {
      countEl.textContent = "0 matches";
      return;
    }

    let res;
    try {
      res = engine.query(src, q);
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
      li.textContent = "No matching artifacts in the snippet above.";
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
      summary.textContent = summarizeQueryItem(item);

      li.append(kind, ref, summary);

      if (item.blame) {
        const badgeInfo = formatActorBadge(item.blame);
        if (badgeInfo.text) {
          const prov = document.createElement("span");
          prov.className = `live-query-prov${badgeInfo.cls ? ` ${badgeInfo.cls}` : ""}`;
          prov.textContent = badgeInfo.text;
          li.appendChild(prov);
        }
      }

      resultsEl.appendChild(li);
    }
  };

  presetBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-wb-preset");
      const preset = key ? WORKBENCH_PRESETS[key] : null;
      if (!preset) return;
      presetBtns.forEach((b) => b.setAttribute("aria-pressed", b === btn ? "true" : "false"));
      passage.leafSource = preset.leaf;
      queryInput.value = preset.query;
      runLiveQuery();
    });
  });

  queryChips.forEach((chip) => {
    chip.addEventListener("click", () => {
      const q = chip.getAttribute("data-wb-qchip") || "";
      queryInput.value = q;
      runLiveQuery();
    });
  });

  queryInput.addEventListener("input", runLiveQuery);
  passage.addEventListener("interleaf-change", runLiveQuery);
  runLiveQuery();
}

export function hydrateDocsEmbeds() {
  if (!enginePromise) {
    enginePromise = loadInterleaf("/interleaf_wasm.wasm").then((engine) => {
      defineInterleafPassage({ engine });
      return engine;
    });
  }
  return enginePromise.then((engine) => {
    document.querySelectorAll("[data-live-workbench]").forEach((wb) => bindWorkbench(wb, engine));
  });
}
