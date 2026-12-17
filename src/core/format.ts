import type { Diagnostic } from "./parser";
import { callWasm } from "./wasm-bridge";

export function formatDocument(source: string): string {
  return callWasm("wasm_format_document", source);
}

export function applyDiagnosticFix(source: string, diag: Diagnostic, actor = "human:reader"): string {
  const lines = source.split(/\r?\n/);
  if (diag.fixKind === "add-header-by") {
    return `by ${actor}\n${source}`;
  }
  if (diag.fixKind === "strip-status") {
    const idx = Math.max(0, diag.line - 1);
    const line = lines[idx] ?? "";
    if (/^status\s+\S+$/.test(line.trim())) {
      lines.splice(idx, 1);
      return lines.join("\n");
    }
    const bm = /\s*\[([^\]]+)\]\s*$/.exec(line);
    if (bm) {
      const kept = bm[1]
        .split(",")
        .map((p) => p.trim())
        .filter((p) => p && !/^status\s+/.test(p));
      lines[idx] = kept.length > 0 ? `${line.slice(0, bm.index)} [${kept.join(", ")}]` : line.slice(0, bm.index);
      return lines.join("\n");
    }
  }
  if (diag.fixKind === "strip-translation") {
    const idx = Math.max(0, diag.line - 1);
    const line = lines[idx] ?? "";
    if (/^translation\s+\S+$/.test(line.trim())) {
      lines.splice(idx, 1);
      return lines.join("\n");
    }
  }
  if (diag.fixKind === "normalize-ref") {
    return formatDocument(source);
  }
  return source;
}
