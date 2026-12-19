import type { Diagnostic } from "./parser";
import { callWasm } from "./wasm-bridge";

export function formatDocument(source: string): string {
  return callWasm("wasm_format_document", source);
}

export function applyDiagnosticFix(
  source: string,
  diag: Diagnostic,
  actor = "human:reader",
  date?: string,
): string {
  return callWasm(
    "wasm_apply_mutation",
    JSON.stringify({
      op: "applyDiagnosticFix",
      source,
      code: diag.code,
      line: diag.line,
      defaultActor: actor,
      ...(date ? { date } : {}),
    }),
  );
}
