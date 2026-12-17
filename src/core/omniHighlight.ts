// ---------------------------------------------------------------------------
// Omnibox Suggestion Highlighting (verbatim & near-verbatim word matching)
// ---------------------------------------------------------------------------

export interface HighlightSegment {
  readonly text: string;
  readonly match: boolean;
}

export interface OmniHighlightSpec {
  readonly phrases: readonly string[];
  readonly terms: readonly string[];
}

const MULTI_WORD_STOPWORDS = new Set([
  "a",
  "an",
  "the",
  "in",
  "of",
  "to",
  "by",
  "at",
  "on",
  "or",
  "is",
  "it",
  "as",
  "be",
  "and",
  "for",
]);

const WORD_TOKEN_RE = /#?[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu;

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeWord(word: string): string {
  return word
    .replace(/^#/, "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’]/g, "")
    .toLowerCase();
}

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[\p{L}\p{N}]/u.test(ch);
}

/**
 * Lightweight English stemmer for near-verbatim inflection matching
 * (forgive/forgiving/forgiven, love/loved/loving, grace/gracious, justify/justified, sin/sinned).
 */
function simpleStem(norm: string): string {
  if (norm.length <= 3) return norm;
  let s = norm;

  const suffixes = [
    "ication",
    "ation",
    "ition",
    "iful",
    "ment",
    "ness",
    "ious",
    "less",
    "able",
    "ible",
    "ical",
    "ual",
    "ful",
    "ing",
    "ied",
    "ies",
    "est",
    "ers",
    "er",
    "ed",
    "es",
    "en",
    "ly",
    "al",
  ];

  for (const suf of suffixes) {
    if (s.endsWith(suf) && s.length - suf.length >= 3) {
      s = s.slice(0, -suf.length);
      break;
    }
  }

  // Strip plural/3rd-person -s, avoiding -ss, -us, -is (bless, jesus, righteous, this)
  if (
    s === norm &&
    s.endsWith("s") &&
    !s.endsWith("ss") &&
    !s.endsWith("us") &&
    !s.endsWith("is") &&
    s.length >= 4
  ) {
    s = s.slice(0, -1);
  }

  // Collapse doubled trailing consonant after suffix strip (sinned -> sinn -> sin)
  if (s !== norm && s.length >= 4 && s[s.length - 1] === s[s.length - 2] && /[bcdfghjklmnpqrstvwxz]/.test(s[s.length - 1])) {
    s = s.slice(0, -1);
  }

  // Strip trailing silent 'e' (forgive -> forgiv, grace -> grac, love -> lov)
  if (s.length >= 4 && s.endsWith("e") && !s.endsWith("ee")) {
    s = s.slice(0, -1);
  } else if (s.length >= 4 && s.endsWith("y") && /[bcdfghjklmnpqrstvwxz]y$/.test(s)) {
    // justify -> justif, mercy -> merc
    s = s.slice(0, -1);
  }

  return s;
}

/** O(n) check for Damerau-Levenshtein distance <= 1 (1 substitution, insertion, deletion, or adjacent swap). */
function editDistanceAtMost1(a: string, b: string): boolean {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;

  if (la === lb) {
    let diff = -1;
    for (let i = 0; i < la; i++) {
      if (a[i] !== b[i]) {
        if (diff === -1) {
          diff = i;
        } else {
          // Allow single adjacent transposition (e.g. romnas <-> romans)
          if (i === diff + 1 && a[diff] === b[i] && a[i] === b[diff]) {
            for (let j = i + 1; j < la; j++) {
              if (a[j] !== b[j]) return false;
            }
            return true;
          }
          return false;
        }
      }
    }
    return true;
  }

  // Insertion / deletion of 1 character
  const shorter = la < lb ? a : b;
  const longer = la < lb ? b : a;
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < shorter.length && j < longer.length) {
    if (shorter[i] === longer[j]) {
      i++;
      j++;
    } else if (!skipped) {
      skipped = true;
      j++;
    } else {
      return false;
    }
  }
  return true;
}

function isNearVerbatimMatch(wordNorm: string, queryNorm: string, allowShortPrefix: boolean): boolean {
  if (!wordNorm || !queryNorm) return false;
  if (wordNorm === queryNorm) return true;

  // Prefix match (e.g. "rom" -> "Romans", "condemn" -> "condemnation"; 2-char prefix like "ps" -> "Psalms" only for single-word queries)
  const minPrefix = allowShortPrefix ? 2 : 3;
  if (queryNorm.length >= minPrefix && wordNorm.startsWith(queryNorm)) return true;

  // Reverse prefix for inflected query vs base word (e.g. "graceful" -> "grace")
  if (queryNorm.length >= 4 && wordNorm.length >= 4 && queryNorm.startsWith(wordNorm)) return true;

  // Stem match for inflections (e.g. "forgiving" <-> "forgive"/"forgiven", "loved" <-> "love")
  if (queryNorm.length >= 3 && wordNorm.length >= 3) {
    const qs = simpleStem(queryNorm);
    const ws = simpleStem(wordNorm);
    if (qs.length >= 3 && qs === ws) return true;
  }

  // 1-edit typo tolerance on words of length >= 5 (avoids short false positives like sin/son, love/live)
  if (queryNorm.length >= 5 && wordNorm.length >= 5 && editDistanceAtMost1(wordNorm, queryNorm)) {
    return true;
  }

  return false;
}

function extractWordTokens(input: string): string[] {
  const out: string[] = [];
  for (const m of input.matchAll(WORD_TOKEN_RE)) {
    out.push(m[0]);
  }
  return out;
}

function addTokensToTerms(tokens: readonly string[], terms: string[]): void {
  const filtered =
    tokens.length > 1
      ? tokens.filter((t) => {
          const n = normalizeWord(t);
          return n.length >= 2 && !MULTI_WORD_STOPWORDS.has(n);
        })
      : tokens.filter((t) => normalizeWord(t).length >= 2);
  const chosen = filtered.length > 0 ? filtered : tokens.filter((t) => normalizeWord(t).length >= 2);
  for (const t of chosen) {
    const n = normalizeWord(t);
    if (n && !terms.includes(n)) terms.push(n);
  }
}

/**
 * Extracts verbatim phrases and normalized query terms from omnibox input
 * (plain text, natural shorthand like "grace in romans", or structured queries).
 */
export function extractOmniHighlightSpec(omniInput: string): OmniHighlightSpec {
  const raw = omniInput.trim();
  if (!raw) return { phrases: [], terms: [] };

  const phrases: string[] = [];
  const terms: string[] = [];

  const isStructured =
    /^(artifacts|marks|xrefs|notes|reads|verses|chapters|chains|where|all)\b/i.test(raw) ||
    /^(?:not\s+)?(?:contains|has)\b/i.test(raw) ||
    /^(?:ref|from|to|links|text(?:\[[A-Za-z0-9_-]+\])?|word(?:\[[A-Za-z0-9_-]+\])?|strongs|tag|by|style|rel|plan|date|kind|section|book|testament|entity)\s*(?:!=|!~|<=|>=|=|~|<|>|\b(?:in|not\s+in|contains|not\s+contains)\b)/i.test(
      raw,
    );
  if (isStructured) {
    for (const m of raw.matchAll(/(?:\btext(?:\[[A-Za-z0-9_-]+\])?\s*(?:~|contains)|\bcontains)\s*\/((?:\\.|[^/])+)\//gi)) {
      const cleaned = m[1].replace(/\\([.*+?^${}()|[\]\\/])/g, "$1").trim();
      const toks = extractWordTokens(cleaned);
      if (toks.length >= 2) phrases.push(cleaned);
      addTokensToTerms(toks, terms);
    }
    for (const m of raw.matchAll(/(?:\btext(?:\[[A-Za-z0-9_-]+\])?\s*(?:~|contains)|\bcontains)\s*"([^"]+)"/gi)) {
      const cleaned = m[1].trim();
      const toks = extractWordTokens(cleaned);
      if (toks.length >= 2) phrases.push(cleaned);
      addTokensToTerms(toks, terms);
    }
    for (const m of raw.matchAll(/\bword(?:\[[A-Za-z0-9_-]+\])?\s*=\s*(?:"([^"]+)"|([A-Za-z0-9_*]+))/gi)) {
      const cleaned = (m[1] ?? m[2] ?? "").replace(/\*+$/, "").trim();
      if (cleaned) addTokensToTerms(extractWordTokens(cleaned), terms);
    }
    for (const m of raw.matchAll(/\bword(?:\[[A-Za-z0-9_-]+\])?\s+in\s*\(([^)]+)\)/gi)) {
      addTokensToTerms(extractWordTokens(m[1].replace(/["*]/g, " ")), terms);
    }
    for (const m of raw.matchAll(/tag\s*=\s*(#?[\w-]+)/gi)) {
      const n = normalizeWord(m[1]);
      if (n.length >= 2 && !terms.includes(n)) terms.push(n);
    }
    for (const m of raw.matchAll(/strongs\s*=\s*([GH]\d+)/gi)) {
      const n = normalizeWord(m[1]);
      if (n && !terms.includes(n)) terms.push(n);
    }
    return { phrases, terms };
  }

  // Natural shorthand "<term> in <scope>" (e.g. "grace in romans", "steadfast love in psalms")
  const inScopeM = /^(.+?)\s+in\s+(.+)$/i.exec(raw);
  if (inScopeM) {
    const left = inScopeM[1].trim();
    const right = inScopeM[2].trim();
    const leftTokens = extractWordTokens(left);
    const rightTokens = extractWordTokens(right);
    if (leftTokens.length >= 2) phrases.push(left);
    addTokensToTerms(leftTokens, terms);
    addTokensToTerms(rightTokens, terms);
    return { phrases, terms };
  }

  const tokens = extractWordTokens(raw);
  if (tokens.length >= 2) phrases.push(raw);
  addTokensToTerms(tokens, terms);
  return { phrases, terms };
}

/**
 * Splits `text` into plain and matched (`match: true`) segments for bold rendering
 * when verbatim phrases or near-verbatim words match `spec`.
 */
export function splitOmniHighlight(text: string, spec: OmniHighlightSpec): readonly HighlightSegment[] {
  if (!text || (spec.phrases.length === 0 && spec.terms.length === 0)) {
    return [{ text, match: false }];
  }

  const ranges: Array<[number, number]> = [];

  // 1. Verbatim multi-word phrase matches (allowing flexible whitespace/hyphenation & apostrophes)
  for (const phrase of spec.phrases) {
    const toks = extractWordTokens(phrase);
    if (toks.length < 2) continue;
    const pattern = toks
      .map((t) => {
        const clean = t.replace(/^#/, "");
        // Allow optional apostrophe variants inside/before trailing s (e.g. "gods" -> "God's")
        return escapeRegex(clean).replace(/['’]/g, "['’]?");
      })
      .join("[\\s\\-–—,:;]+");
    const re = new RegExp(pattern, "giu");
    for (const m of text.matchAll(re)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      if (end > start && !isWordChar(text[start - 1]) && !isWordChar(text[end])) {
        ranges.push([start, end]);
      }
    }
  }

  // 2. Verbatim & near-verbatim word matches
  if (spec.terms.length > 0) {
    const allowShortPrefix = spec.terms.length === 1 && spec.phrases.length === 0;
    for (const m of text.matchAll(WORD_TOKEN_RE)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      const wNorm = normalizeWord(m[0]);
      if (!wNorm) continue;
      if (spec.terms.some((q) => isNearVerbatimMatch(wNorm, q, allowShortPrefix))) {
        ranges.push([start, end]);
      }
    }
  }

  if (ranges.length === 0) return [{ text, match: false }];

  // Merge overlapping intervals
  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: Array<[number, number]> = [ranges[0]];
  for (let i = 1; i < ranges.length; i++) {
    const prev = merged[merged.length - 1];
    const cur = ranges[i];
    if (cur[0] <= prev[1]) {
      prev[1] = Math.max(prev[1], cur[1]);
    } else {
      merged.push([cur[0], cur[1]]);
    }
  }

  const segments: HighlightSegment[] = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) {
      segments.push({ text: text.slice(cursor, start), match: false });
    }
    segments.push({ text: text.slice(start, end), match: true });
    cursor = end;
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), match: false });
  }
  return segments;
}
