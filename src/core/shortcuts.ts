export type ShortcutCategory = "Navigation" | "Panels" | "Reading" | "Study";

export type ShortcutId =
  | "omnibox"
  | "omnibox_slash"
  | "chapters"
  | "prev_chapter"
  | "next_chapter"
  | "graph"
  | "raw"
  | "raw_all"
  | "script"
  | "display"
  | "shortcuts"
  | "translation"
  | "theme"
  | "layout"
  | "mark_read"
  | "triage";

export interface ShortcutCommandDef {
  readonly id: ShortcutId;
  readonly label: string;
  readonly description: string;
  readonly category: ShortcutCategory;
  readonly defaultKey: string;
  readonly whileTyping?: boolean;
  readonly whileModal?: boolean;
}

export const SHORTCUT_CATEGORIES: readonly ShortcutCategory[] = [
  "Navigation",
  "Panels",
  "Reading",
  "Study",
];

/**
 * Single declarative source of truth for built-in and customizable shortcuts.
 * Drives active keyboard listeners, the `?` shortcut editor modal, Omnibox hints,
 * and topbar tooltips without duplicate tables.
 */
export const SHORTCUT_COMMANDS: readonly ShortcutCommandDef[] = [
  {
    id: "omnibox",
    label: "Open Omnibox",
    description: "Search verses, Strong's, #tags, or run queries",
    category: "Navigation",
    defaultKey: "mod+k",
    whileTyping: true,
    whileModal: true,
  },
  {
    id: "omnibox_slash",
    label: "Quick search",
    description: "Open Omnibox while reading",
    category: "Navigation",
    defaultKey: "/",
  },
  {
    id: "chapters",
    label: "Choose passage",
    description: "Open the 66-book chapter picker",
    category: "Navigation",
    defaultKey: "c",
  },
  {
    id: "prev_chapter",
    label: "Previous chapter",
    description: "Load the chapter above in the reading stream",
    category: "Navigation",
    defaultKey: "[",
  },
  {
    id: "next_chapter",
    label: "Next chapter",
    description: "Append the next chapter below",
    category: "Navigation",
    defaultKey: "]",
  },
  {
    id: "graph",
    label: "Open Graph View",
    description: "Explore cross-references and study history",
    category: "Navigation",
    defaultKey: "g",
  },
  {
    id: "raw",
    label: "Reader / Raw view",
    description: "Toggle between rendered Bible reading and full-page raw .leaf",
    category: "Panels",
    defaultKey: "r",
  },
  {
    id: "raw_all",
    label: "Raw view (all)",
    description: "Open full-page raw .leaf across the entire file (unscoped)",
    category: "Panels",
    defaultKey: "shift+r",
  },
  {
    id: "script",
    label: "Study controls",
    description: "Open files, sync, history, JSON & agent skill panel",
    category: "Panels",
    defaultKey: "s",
  },
  {
    id: "display",
    label: "Display settings",
    description: "Translation, layout, typeface & theme",
    category: "Panels",
    defaultKey: "d",
  },
  {
    id: "shortcuts",
    label: "Keyboard shortcuts",
    description: "View or customize all shortcuts",
    category: "Panels",
    defaultKey: "?",
    whileModal: true,
  },
  {
    id: "translation",
    label: "Switch translation",
    description: "Toggle between BSB and KJV",
    category: "Reading",
    defaultKey: "t",
  },
  {
    id: "theme",
    label: "Toggle theme",
    description: "Switch between Paper (light) and Ink (dark)",
    category: "Reading",
    defaultKey: "shift+t",
  },
  {
    id: "layout",
    label: "Toggle verse layout",
    description: "Switch between flowing paragraphs and verse-by-verse",
    category: "Reading",
    defaultKey: "v",
  },
  {
    id: "mark_read",
    label: "Mark chapter read",
    description: "Log today's read date on the current chapter",
    category: "Study",
    defaultKey: "m",
  },
  {
    id: "triage",
    label: "Triage AI proposals",
    description: "Review unverified AI suggestions one by one",
    category: "Study",
    defaultKey: "p",
  },
];

export const SHORTCUT_BY_ID: ReadonlyMap<ShortcutId, ShortcutCommandDef> = new Map(
  SHORTCUT_COMMANDS.map((c) => [c.id, c]),
);

export interface ParsedCombo {
  readonly key: string;
  readonly mod: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}

const MODIFIER_KEYS = new Set(["Meta", "Control", "Shift", "Alt", "OS", "AltGraph"]);

const SHIFTED_SYMBOL_KEYS = new Set([
  "?",
  "!",
  "@",
  "#",
  "$",
  "%",
  "^",
  "&",
  "*",
  "(",
  ")",
  "_",
  "+",
  "{",
  "}",
  "|",
  ":",
  '"',
  "<",
  ">",
  "~",
]);

export function parseShortcutCombo(combo: string): ParsedCombo | null {
  const trimmed = combo.trim();
  if (!trimmed) return null;
  const parts = trimmed.split("+");
  let mod = false;
  let alt = false;
  let shift = false;
  let key = "";
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (i < parts.length - 1) {
      const low = p.toLowerCase();
      if (low === "mod" || low === "cmd" || low === "ctrl" || low === "meta") mod = true;
      else if (low === "alt" || low === "opt") alt = true;
      else if (low === "shift") shift = true;
    } else {
      key = p.length === 1 ? (shift && /^[a-z]$/i.test(p) ? p.toUpperCase() : p) : p;
    }
  }
  if (!key) return null;
  return { key, mod, alt, shift };
}

export function eventToShortcutCombo(ev: {
  readonly key: string;
  readonly meta?: boolean;
  readonly ctrl?: boolean;
  readonly alt?: boolean;
  readonly shift?: boolean;
}): string | null {
  if (!ev.key || MODIFIER_KEYS.has(ev.key)) return null;
  if (ev.key === "Escape" || ev.key === "Tab" || ev.key === "Enter") return null;

  const mod = Boolean(ev.meta || ev.ctrl);
  const alt = Boolean(ev.alt);
  const isLetter = /^[a-z]$/i.test(ev.key);
  const isShiftedSymbol = SHIFTED_SYMBOL_KEYS.has(ev.key);
  const shift = Boolean(ev.shift) && (isLetter || !isShiftedSymbol);

  const parts: string[] = [];
  if (mod) parts.push("mod");
  if (alt) parts.push("alt");
  if (shift) parts.push("shift");
  parts.push(isLetter ? ev.key.toLowerCase() : ev.key);
  return parts.join("+");
}

export function resolveShortcutCombo(
  id: ShortcutId,
  overrides: Readonly<Record<string, string>>,
): string {
  if (Object.prototype.hasOwnProperty.call(overrides, id)) {
    return overrides[id] ?? "";
  }
  return SHORTCUT_BY_ID.get(id)?.defaultKey ?? "";
}

export function applyShortcutOverride(
  overrides: Readonly<Record<string, string>>,
  id: ShortcutId,
  nextCombo: string,
): Record<string, string> {
  const next: Record<string, string> = { ...overrides };
  const def = SHORTCUT_BY_ID.get(id);
  if (!def) return next;

  // Clear any conflicting command that currently holds the same binding
  if (nextCombo) {
    for (const cmd of SHORTCUT_COMMANDS) {
      if (cmd.id === id) continue;
      if (resolveShortcutCombo(cmd.id, next) === nextCombo) {
        next[cmd.id] = "";
      }
    }
  }

  if (nextCombo === def.defaultKey) {
    delete next[id];
  } else {
    next[id] = nextCombo;
  }
  return next;
}

export function formatShortcutCombo(combo: string): string {
  const parsed = parseShortcutCombo(combo);
  if (!parsed) return "";
  const isMac =
    typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
  const parts: string[] = [];
  if (parsed.mod) parts.push(isMac ? "Cmd" : "Ctrl");
  if (parsed.alt) parts.push("Alt");
  if (parsed.shift) parts.push("Shift");
  const keyLabel =
    parsed.key === " "
      ? "Space"
      : parsed.key === "Escape"
        ? "Esc"
        : parsed.key === "ArrowLeft"
          ? "Left"
          : parsed.key === "ArrowRight"
            ? "Right"
            : parsed.key === "ArrowUp"
              ? "Up"
              : parsed.key === "ArrowDown"
                ? "Down"
                : parsed.key.length === 1
                  ? parsed.key.toUpperCase()
                  : parsed.key;
  parts.push(keyLabel);
  return parts.join("+");
}
