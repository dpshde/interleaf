import { loadRouteBibleSuggestions } from "./demo-provider";

export type StudyTools = typeof import("./study-tools");

let loadedTools: StudyTools | null = null;
let loadPromise: Promise<StudyTools> | null = null;

export function getStudyTools(): StudyTools | null {
  return loadedTools;
}

export function ensureStudyTools(): Promise<StudyTools> {
  if (loadedTools) return Promise.resolve(loadedTools);
  if (loadPromise) return loadPromise;
  loadPromise = Promise.all([
    import("./study-tools"),
    loadRouteBibleSuggestions(),
  ]).then(([mod]) => {
    loadedTools = mod;
    return mod;
  });
  return loadPromise;
}

export async function ensureWasmReady(): Promise<StudyTools> {
  const tools = await ensureStudyTools();
  await tools.initFullInterleafWasm();
  return tools;
}
