/**
 * UI display formatting for Interleaf actors.
 *
 * Raw `.leaf` source remains strictly explicit (`by human:<id>`, `by ai:<model>`,
 * `verified human:<id> YYYY-MM-DD`). In rendered UIs, humans are the default and
 * render directly as their name (`dylan`, `clara`, `pastor-mark`), while AI actors
 * keep explicit prefixed `ai:<model>` syntax so non-human authorship stands out.
 */

export function formatActorDisplay(
  raw: string | null | undefined,
  opts?: { readonly compactAi?: boolean },
): string {
  const s = (raw ?? "").trim();
  if (!s) return "";
  if (/^human:\*$/i.test(s)) return "any person";
  if (/^human:/i.test(s)) return s.slice(6);
  if (/^source:/i.test(s)) return s.slice(7);
  if (/^group:/i.test(s)) return s.slice(6);
  if (/^rule:/i.test(s)) return "rule";
  if (/^tool:/i.test(s)) return s.slice(5);
  if (/^ai:/i.test(s)) {
    const model = s.slice(3);
    if (opts?.compactAi && model && model !== "*") {
      const head = model.split("-")[0] || model;
      return `ai:${head}`;
    }
    return `ai:${model}`;
  }
  return s;
}
