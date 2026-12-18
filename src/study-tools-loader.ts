import { loadRouteBibleSuggestions } from "./demo-provider";

export type StudyTools = typeof import("./study-tools");

let loadedTools: StudyTools | null = null;
let loadPromise: Promise<StudyTools> | null = null;
const loadedFonts = new Set<string>();

const FONT_URLS: Readonly<Partial<Record<"mono" | "literata", string>>> = {
  // Helix Mono is self-hosted in /fonts/HelixMono-{Regular,Medium,SemiBold,Bold}.woff2.
  literata:
    "https://fonts.googleapis.com/css2?family=Literata:ital,opsz,wght@0,7..72,400..500;1,7..72,400..500&display=swap",
};

export function ensureFontStylesheet(family: "mono" | "literata"): void {
  const url = FONT_URLS[family];
  if (!url || typeof document === "undefined" || loadedFonts.has(family)) return;
  loadedFonts.add(family);
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = url;
  document.head.appendChild(link);
}

export function getStudyTools(): StudyTools | null {
  return loadedTools;
}

export function ensureStudyTools(): Promise<StudyTools> {
  if (loadedTools) return Promise.resolve(loadedTools);
  if (loadPromise) return loadPromise;
  ensureFontStylesheet("mono");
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
  await tools.initInterleafWasm();
  return tools;
}
