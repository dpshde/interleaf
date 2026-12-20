import { loadInterleaf } from "../packages/interleaf/index.js";
import { defineInterleafPassage } from "../packages/interleaf-embed/core.js";

let ready = null;

export function hydrateDocsEmbeds() {
  if (!ready) {
    ready = loadInterleaf("/interleaf_wasm.wasm").then((engine) => {
      defineInterleafPassage({ engine });
    });
  }
  return ready;
}
