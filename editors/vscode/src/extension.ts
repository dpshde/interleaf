import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { createInterleafSync, type InterleafEngine, type IntelliSenseItem } from "../../../packages/interleaf/index.js";

const LANGUAGE_ID = "interleaf";
const TRIGGER_CHARS = ["@", "#", "[", " ", ":", ".", "-", ">", "="];
const DIAGNOSTIC_DEBOUNCE_MS = 120;

let engine: InterleafEngine | null = null;
let extensionRoot = "";
const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();

function loadEngine(): InterleafEngine {
  if (engine) return engine;
  const wasmPath = path.join(extensionRoot, "dist", "interleaf_wasm.wasm");
  const bytes = fs.readFileSync(wasmPath);
  engine = createInterleafSync(bytes);
  return engine;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function configuredActor(doc: vscode.TextDocument): string {
  const cfg = vscode.workspace.getConfiguration("interleaf", doc.uri);
  const value = cfg.get<string>("actor", "human:reader").trim();
  return value || "human:reader";
}

function diagnosticsEnabled(doc: vscode.TextDocument): boolean {
  const cfg = vscode.workspace.getConfiguration("interleaf", doc.uri);
  return cfg.get<boolean>("diagnostics.enabled", true);
}

function mapCompletionKind(kind: string): vscode.CompletionItemKind {
  switch (kind) {
    case "ref":
    case "book":
      return vscode.CompletionItemKind.Reference;
    case "style":
      return vscode.CompletionItemKind.Color;
    case "tag":
      return vscode.CompletionItemKind.Keyword;
    case "actor":
    case "blame":
      return vscode.CompletionItemKind.User;
    case "strongs":
      return vscode.CompletionItemKind.Constant;
    case "plan":
      return vscode.CompletionItemKind.Event;
    case "snippet":
    case "directive":
      return vscode.CompletionItemKind.Snippet;
    case "field":
    case "meta":
      return vscode.CompletionItemKind.Property;
    case "operator":
      return vscode.CompletionItemKind.Operator;
    default:
      return vscode.CompletionItemKind.Text;
  }
}

function toCompletionItem(
  doc: vscode.TextDocument,
  item: IntelliSenseItem,
  idx: number,
): vscode.CompletionItem {
  const ci = new vscode.CompletionItem(item.label, mapCompletionKind(item.kind));
  ci.detail = item.detail || undefined;
  ci.insertText = item.insertText;
  ci.range = new vscode.Range(
    doc.positionAt(Math.max(0, item.replaceStart)),
    doc.positionAt(Math.max(0, item.replaceEnd)),
  );
  ci.sortText = String(idx).padStart(4, "0");
  if (item.chain) {
    ci.command = {
      command: "editor.action.triggerSuggest",
      title: "Continue Interleaf completion",
    };
  }
  return ci;
}

function refreshDiagnostics(
  doc: vscode.TextDocument,
  collection: vscode.DiagnosticCollection,
): void {
  if (doc.languageId !== LANGUAGE_ID) return;
  if (!diagnosticsEnabled(doc)) {
    collection.delete(doc.uri);
    return;
  }
  const core = loadEngine();
  const parsed = core.parse(doc.getText());
  const diags: vscode.Diagnostic[] = [];
  for (const d of parsed.diagnostics) {
    const lineIdx = Math.max(0, Math.min(doc.lineCount - 1, d.line - 1));
    const lineText = doc.lineAt(lineIdx).text;
    const startChar = Math.max(0, lineText.search(/\S/));
    const endChar = Math.max(startChar + 1, lineText.length);
    const range = new vscode.Range(lineIdx, lineText.trim() ? startChar : 0, lineIdx, endChar);
    const severity =
      d.severity === "error"
        ? vscode.DiagnosticSeverity.Error
        : vscode.DiagnosticSeverity.Warning;
    const vd = new vscode.Diagnostic(range, d.message, severity);
    vd.source = "interleaf";
    vd.code = d.code;
    diags.push(vd);
  }
  collection.set(doc.uri, diags);
}

function scheduleDiagnostics(
  doc: vscode.TextDocument,
  collection: vscode.DiagnosticCollection,
): void {
  const key = doc.uri.toString();
  const prev = pendingTimers.get(key);
  if (prev) clearTimeout(prev);
  const timer = setTimeout(() => {
    pendingTimers.delete(key);
    refreshDiagnostics(doc, collection);
  }, DIAGNOSTIC_DEBOUNCE_MS);
  pendingTimers.set(key, timer);
}

function extractCandidateRef(line: string, ch: number): { token: string; start: number; end: number } | null {
  const bracketOpen = line.lastIndexOf("[[", ch);
  if (bracketOpen >= 0) {
    const bracketClose = line.indexOf("]]", bracketOpen + 2);
    if (bracketClose >= ch) {
      return {
        token: line.slice(bracketOpen + 2, bracketClose).trim(),
        start: bracketOpen + 2,
        end: bracketClose,
      };
    }
  }
  let start = ch;
  while (start > 0 && !/[\s,;()\[\]"]/.test(line[start - 1])) start--;
  let end = ch;
  while (end < line.length && !/[\s,;()\[\]"]/.test(line[end])) end++;
  if (start === end) return null;
  const raw = line.slice(start, end).replace(/^@/, "");
  if (!raw || raw.startsWith("#") || raw.includes(":")) return null;
  return { token: raw, start: line[start] === "@" ? start + 1 : start, end };
}

function formatEdits(doc: vscode.TextDocument): vscode.TextEdit[] {
  const original = doc.getText();
  const formatted = loadEngine().format(original);
  if (formatted === original) return [];
  const fullRange = new vscode.Range(
    doc.positionAt(0),
    doc.positionAt(original.length),
  );
  return [vscode.TextEdit.replace(fullRange, formatted)];
}

export function activate(context: vscode.ExtensionContext): void {
  extensionRoot = context.extensionPath;
  loadEngine();
  const diagnostics = vscode.languages.createDiagnosticCollection(LANGUAGE_ID);
  context.subscriptions.push(diagnostics);

  for (const doc of vscode.workspace.textDocuments) {
    if (doc.languageId === LANGUAGE_ID) refreshDiagnostics(doc, diagnostics);
  }

  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument((doc) => refreshDiagnostics(doc, diagnostics)),
    vscode.workspace.onDidSaveTextDocument((doc) => refreshDiagnostics(doc, diagnostics)),
    vscode.workspace.onDidChangeTextDocument((ev) => scheduleDiagnostics(ev.document, diagnostics)),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      const key = doc.uri.toString();
      const prev = pendingTimers.get(key);
      if (prev) {
        clearTimeout(prev);
        pendingTimers.delete(key);
      }
      diagnostics.delete(doc.uri);
    }),
    vscode.workspace.onDidChangeConfiguration((ev) => {
      if (!ev.affectsConfiguration("interleaf.diagnostics.enabled")) return;
      for (const doc of vscode.workspace.textDocuments) {
        if (doc.languageId === LANGUAGE_ID) refreshDiagnostics(doc, diagnostics);
      }
    }),
    vscode.languages.registerCompletionItemProvider(
      { language: LANGUAGE_ID },
      {
        provideCompletionItems(doc, position, _token, ctx) {
          const core = loadEngine();
          const source = doc.getText();
          const cursor = doc.offsetAt(position);
          const result = core.completeLeaf({
            mode: "script",
            text: source,
            source,
            cursor,
            manual: ctx.triggerKind === vscode.CompletionTriggerKind.Invoke,
            activeActor: configuredActor(doc),
            todayIso: todayIso(),
          });
          if (!result.items || result.items.length === 0) return undefined;
          return result.items.map((item, idx) => toCompletionItem(doc, item, idx));
        },
      },
      ...TRIGGER_CHARS,
    ),
    vscode.languages.registerDocumentFormattingEditProvider(
      { language: LANGUAGE_ID },
      {
        provideDocumentFormattingEdits(doc) {
          return formatEdits(doc);
        },
      },
    ),
    vscode.languages.registerHoverProvider(
      { language: LANGUAGE_ID },
      {
        provideHover(doc, position) {
          const line = doc.lineAt(position.line).text;
          const cand = extractCandidateRef(line, position.character);
          if (!cand) return undefined;
          const core = loadEngine();
          const parsed = core.parseRef(cand.token);
          if (!parsed) return undefined;
          const label = core.humanRefLabel(parsed.canonical);
          const detail =
            parsed.chapter !== null && parsed.verseStart === null
              ? `${core.engMaxVerse(parsed.book, parsed.chapter) ?? "?"} verses`
              : parsed.canonical;
          const md = new vscode.MarkdownString();
          md.appendMarkdown(`**${label}** \`${detail}\``);
          return new vscode.Hover(md, new vscode.Range(position.line, cand.start, position.line, cand.end));
        },
      },
    ),
    vscode.commands.registerCommand("interleaf.formatDocument", async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.languageId !== LANGUAGE_ID) return;
      const edits = formatEdits(editor.document);
      if (edits.length === 0) return;
      const we = new vscode.WorkspaceEdit();
      we.set(editor.document.uri, edits);
      await vscode.workspace.applyEdit(we);
    }),
  );
}

export function deactivate(): void {
  for (const timer of pendingTimers.values()) clearTimeout(timer);
  pendingTimers.clear();
}
