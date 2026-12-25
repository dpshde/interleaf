/**
 * interleaf-embed — drop-in <interleaf-passage> Web Component backed by
 * `interleaf` (Rust/WASM) and `@faith-tools/bible-sdk`.
 *
 * Hosts that already manage their own Interleaf WASM instance can import
 * `interleaf-embed/core` and pass `{ engine }` to `defineInterleafPassage()`.
 */

import { _setDefaultEngineLoader } from "./core.js";

_setDefaultEngineLoader(() => import("interleaf").then((mod) => mod.loadInterleaf()));

export {
  INTERLEAF_PASSAGE_TAG,
  InterleafPassageElement,
  autolinkScripture,
  createBibleSdkSource,
  defineInterleafPassage,
  findScriptureRefs,
  splitRefForBibleSdk,
} from "./core.js";
